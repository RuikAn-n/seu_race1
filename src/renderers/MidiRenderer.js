import { generalMidiSetup, GM_VOLUME_TRIM, MAX_OUTPUT_LATENCY_MS } from '../config/generalMidi.js';
import { LocalPort } from './LocalPort.js';
import { clamp } from '../lib/math.js';

const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;
const CONTROL_CHANGE = 0xb0;
const CC_EXPRESSION = 11;
const CC_ALL_NOTES_OFF = 123;
const CHANNELS = Array.from({ length: 16 }, (_, index) => index);

/** Prefer the macOS IAC bus; its name is localized ("IAC驱动程序 总线1"). */
export const pickPort = (ports) =>
  ports.find((port) => /iac/i.test(port.name)) ?? ports[0] ?? null;

const defaultTimers = () => {
  try {
    const worker = new Worker(new URL('./tick.worker.js', import.meta.url), { type: 'module' });
    return {
      set: (callback, intervalMs) => {
        worker.onmessage = callback;
        worker.postMessage(intervalMs);
        return worker;
      },
      clear: () => worker.postMessage(0),
    };
  } catch {
    return { set: (callback, ms) => setInterval(callback, ms), clear: (id) => clearInterval(id) };
  }
};

/**
 * Plays the score through Web MIDI or a local SoundFont synthesizer.
 *
 * Same interface as StemRenderer, so the session, transport and scheduler do
 * not care which engine is active. Tempo needs no time-stretching: only the
 * next `lookAhead` seconds are ever committed to the MIDI port, and each pump
 * re-derives event times from the transport, so a tempo change takes effect
 * on the next note. Note-offs live in score time for the same reason.
 *
 * Note-ons and note-offs are tracked by unwrapped transport position
 * (transport.absolute), which keeps looping and joining mid-play exact.
 *
 * A section may have several passages written over the same stretch of time.
 * Events then carry a `variant`, and the section plays only the events of the
 * variant it is set to (setVariant); switching is timed like everything else,
 * so the conductor can re-orchestrate the band on a bar line. An event with a
 * `keyswitch` gets that articulation key sent just ahead of it whenever the
 * instrument is not already on it, whichever passage was playing before.
 *
 * The whole band can be moved to another key (setTranspose), on a bar line
 * like a passage change: every pitched note is shifted, drums and articulation
 * keys are not, and a note the shift takes out of its instrument's range drops
 * or rises an octave back into it.
 */
const KEYSWITCH_LEAD = 0.03;
// A delayed pump can reach the articulation key with under 10 ms to spare.
// Keep on/off distinct even after the take rounds both times to MIDI ticks.
const MIN_KEYSWITCH_SECONDS = 0.004;
/** Expression a soloist plays at: a fixed level, loud enough to stand out over the band. */
const SOLO_EXPRESSION = 118;

export class MidiRenderer {
  constructor({
    sections,
    events,
    controls = [],
    mix = [],
    /** Section-specific pitch and articulation mapping, applied only at output. */
    instruments = {},
    onAttack = null,
    transport,
    secondsPerBeat,
    loopSeconds,
    lookAhead = 0.08,
    intervalMs = 20,
    requestAccess = () => navigator.requestMIDIAccess(),
    timers = null,
    clock = () => performance.now() / 1000,
    /** 1-based channel -> [lowest, highest] note the instrument plays; a shifted note is folded back inside. */
    ranges = {},
    /** 1-based channels that are not pitched (drums): the key leaves them alone. */
    unpitched = [],
  }) {
    this.instruments = instruments;
    this.onAttack = onAttack;
    this.sectionIds = new Set(sections.map((section) => section.id));
    this.table = events.map((event) => ({
      onSeconds: event.start * secondsPerBeat,
      offSeconds: (event.start + event.duration) * secondsPerBeat,
      channel: event.channel - 1,
      note: event.note,
      velocity: event.velocity,
      sectionId: event.sectionId,
      variant: event.variant,
      keyswitch: event.keyswitch,
    }));
    this.expression = new Map();
    this.mix = new Map();
    for (const point of mix) {
      const key = point.sectionId + ':' + point.variant;
      if (!this.mix.has(key)) this.mix.set(key, new Map());
      const lanes = this.mix.get(key);
      const id = point.channel + ':' + point.controller;
      if (!lanes.has(id)) lanes.set(id, []);
      const event = { ...point, channel: point.channel - 1, onSeconds: point.start * secondsPerBeat, mixer: true };
      lanes.get(id).push(event);
      this.table.push(event);
    }
    for (const control of controls) {
      this.table.push({ ...control, channel: control.channel - 1, onSeconds: control.start * secondsPerBeat });
    }
    this.table.sort((a, b) => a.onSeconds - b.onSeconds || (b.controller ?? 0) - (a.controller ?? 0));
    this.variants = new Map(); // sectionId -> [{ from: absolute, variant }], oldest first
    this.keyswitches = new Map(); // channel -> articulation key last sent
    this.shifts = [{ from: -Infinity, semitones: 0 }]; // the key, as [{ from: absolute, semitones }]
    this.ranges = new Map(Object.entries(ranges).map(([channel, range]) => [Number(channel) - 1, range]));
    this.unpitched = new Set(unpitched.map((channel) => channel - 1));
    this.pitchedSections = new Set(this.table.filter(({ channel }) => !this.unpitched.has(channel)).map(({ sectionId }) => sectionId));
    this.oneShots = [];
    this.replacements = [];
    // A soloist playing on its own clock: notes in context time, not score time.
    this.solo = [];
    this.soloOffs = [];
    this.soloChannel = null;
    this.soloUntil = 0;
    this.transport = transport;
    this.loopSeconds = loopSeconds;
    this.lookAhead = lookAhead;
    this.baseAhead = lookAhead;
    this.latency = 0;
    this.gm = false;
    this.local = new LocalPort();
    this.controllers = new Map();
    this.intervalMs = intervalMs;
    this.requestAccess = requestAccess;
    this.timers = timers;
    this.clock = clock;

    this.access = null;
    this.output = null;
    this.onPortsChanged = null;
    this.active = new Map(); // sectionId -> absolute position it starts at
    this.sounding = [];
    this.cursor = 0;
    this.timer = null;
    this.volume = 1;
    this.lastExpression = -1;
    this.earliestStart = 0;
    this.cutoffAt = Infinity;
    this.soloStart = null;
    this.sentCount = 0;
    /** Called with every message sent and the time it is meant to sound, e.g. to record a take. */
    this.tap = null;
  }

  static get supported() {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  get now() {
    return this.clock();
  }

  // ── ports ─────────────────────────────────────────────────────────────

  async connect(autoSelect = true) {
    if (!this.access) {
      this.access = await this.requestAccess();
      this.access.onstatechange = () => {
        if (this.output && this.output.state === 'disconnected') this.output = null;
        this.onPortsChanged?.();
      };
    }
    if (autoSelect && !this.output) this.selectPort(pickPort(this.listPorts())?.id);
    return this.listPorts();
  }

  listPorts() {
    if (!this.access) return [];
    return [...this.access.outputs.values()].map(({ id, name }) => ({ id, name }));
  }

  setLatency(ms) {
    this.latency = this.gm && this.output !== this.local ? clamp(Number(ms) || 0, 0, MAX_OUTPUT_LATENCY_MS) / 1000 : 0;
    this.lookAhead = this.baseAhead + this.latency;
  }

  setupGM() {
    if (!this.gm || !this.output) return;
    for (const msg of generalMidiSetup()) this.send(msg, this.now);
  }

  // Capture the current patch and mix even if recording begins mid-phrase.
  recordingSetup() {
    if (!this.gm) return [];
    return [...generalMidiSetup(), ...this.controllers.values()];
  }

  selectPort(id, gm = this.gm, latency = 0) {
    this.silence();
    this.output = id === this.local.id ? this.local : (id && this.access?.outputs.get(id)) || null;
    this.gm = gm;
    this.controllers.clear();
    this.keyswitches.clear();
    this.expression.clear();
    this.lastExpression = -1;
    this.setLatency(latency);
    this.setupGM();
    return this.portId;
  }

  get portId() {
    return this.output?.id ?? null;
  }

  // ── renderer interface ────────────────────────────────────────────────

  async ready() {
    if (!this.output) throw new Error('No MIDI output selected');
    if (this.output === this.local) await this.local.prepare();
    this.setupGM();
    this.sendExpression(true);
    return this;
  }

  load() {
    return Promise.resolve();
  }

  isLoaded() {
    return true;
  }

  send(bytes, time) {
    const at = Math.max(time, this.clock());
    if (this.gm && (bytes[0] & 0xf0) === CONTROL_CHANGE) {
      const channel = bytes[0] & 15;
      if (bytes[1] === 7) {
        // Keep the score's fader motion while balancing GeneralUser's sections.
        bytes = [bytes[0], 7, Math.min(127, Math.round(bytes[2] * GM_VOLUME_TRIM[channel]))];
      }
      if ([2, 7, 10, 11, 91].includes(bytes[1])) this.controllers.set(channel * 128 + bytes[1], bytes);
    }
    this.output?.send(bytes, (this.latency ? Math.max(this.clock(), at - this.latency) : at) * 1000);
    this.sentCount += 1;
    if (!this.tap) return at;
    // The take only listens: whatever goes wrong there, the band keeps playing.
    try {
      this.tap(bytes, at);
    } catch (error) {
      console.error('[MidiRenderer] recording tap failed', error);
    }
    return at;
  }

  /** Unwrapped transport position at context time `time`. */
  absoluteAt(time) {
    const { transport } = this;
    const now = this.clock();
    transport.advance(now);
    return transport.absolute + Math.max(0, time - Math.max(now, transport.clock)) * transport.tempo;
  }

  start(sectionId, _position, when) {
    if (!this.sectionIds.has(sectionId) || !this.output) return false;
    const from = this.absoluteAt(when) - 1e-6;
    this.active.set(sectionId, from);
    this.restoreMix(sectionId, this.variantAt(sectionId, from), from, when);
    if (this.timer == null) {
      this.cursor = this.transport.absolute - 1e-6;
      this.timers ??= defaultTimers();
      this.timer = this.timers.set(() => this.pump(), this.intervalMs);
    } else if (from < this.cursor) {
      // The cursor already moved past `from` for the sections playing so far;
      // send this section's share of that window, or its first notes are lost.
      this.emit(from, this.cursor, sectionId);
    }
    this.pump();
    return true;
  }

  pump() {
    const { transport } = this;
    if (!transport.running) return;
    const now = this.clock();
    // A count-in can be cancelled. Keep its downbeat out of the port
    // until it actually falls inside the look-ahead window.
    if (now + this.lookAhead < transport.clock) return;
    // Advance the guide and quantized commands on the MIDI clock, including
    // while the stage is behind Logic and animation frames are throttled.
    this.beforePump?.(now);
    if (!transport.running) return;
    const horizon = this.absoluteAt(now + this.lookAhead);

    this.releaseThrough(horizon, now);

    // A sharp reduction in tempo can bring the new horizon behind events
    // already sent. Never move the cursor backwards and replay those notes.
    if (horizon > this.cursor) {
      this.emit(this.cursor, horizon);
      this.cursor = horizon;
    }
    this.emitSolo(now + this.lookAhead);
    this.variants.forEach((timeline) => {
      while (timeline.length > 1 && timeline[1].from <= horizon) timeline.shift();
    });
    while (this.shifts.length > 1 && this.shifts[1].from <= horizon) this.shifts.shift();
  }

  /** An answer can be booked before the preceding note even starts. Check
   * the still-active replacement at release time so a cancelled answer
   * neither clips the old phrase nor leaves a late note-off in a new one. */
  releaseThrough(horizon, now) {
    this.sounding = this.sounding.filter((voice) => {
      let end = Math.min(voice.offAbsolute, this.cutoffAt);
      for (const { sectionId, from, release, variant, attackAt = from } of this.replacements) {
        if (!release || sectionId !== voice.sectionId || from <= voice.onAbsolute || from >= end) continue;
        if (variant == null || variant === this.variantAt(sectionId, attackAt)) end = from;
      }
      const change = this.variants.get(voice.sectionId)?.find(({ from }) => from > voice.onAbsolute);
      if (change) end = Math.min(end, change.from);
      if (end > horizon) return true;
      const off = this.transport.timeOfAbsolute(end, now);
      this.send([NOTE_OFF | voice.channel, voice.note, 0], Math.max(off, voice.onTime));
      return false;
    });
  }

  // ── key ───────────────────────────────────────────────────────────────

  /**
   * From context time `when` on, every pitched note sounds `semitones` above
   * where it is written. Notes held over the change are released on it, and
   * notes the look-ahead already sent past it in the old key are sent again.
   */
  setTranspose(semitones, when = this.clock()) {
    if (!this.transport.running || this.timer == null) {
      this.shifts = [{ from: -Infinity, semitones }];
      return;
    }
    const from = this.absoluteAt(when) - 1e-6;
    while (this.shifts.length > 1 && this.shifts.at(-1).from >= from) this.shifts.pop();
    if (this.shifts.at(-1).semitones === semitones) return;
    this.shifts.push({ from, semitones });
    const now = this.clock();
    const resend = new Set();
    this.sounding = this.sounding.filter((voice) => {
      if (this.unpitched.has(voice.channel)) return true;
      if (voice.onAbsolute < from) {
        voice.offAbsolute = Math.min(voice.offAbsolute, from);
        return true;
      }
      // Already on its way in the old key: take it back, it is played again below.
      this.send([NOTE_OFF | voice.channel, voice.note, 0], Math.max(voice.onTime, now));
      resend.add(voice.sectionId);
      return false;
    });
    if (from < this.cursor) resend.forEach((sectionId) => this.emit(from, this.cursor, sectionId));
  }

  semitonesAt(absolute) {
    for (let index = this.shifts.length - 1; index >= 0; index -= 1) {
      if (this.shifts[index].from <= absolute) return this.shifts[index].semitones;
    }
    return this.shifts[0].semitones;
  }

  /** The note that sounds for written `note` on `channel` at `absolute`. */
  pitchAt(channel, note, absolute) {
    if (this.unpitched.has(channel)) return note;
    const semitones = this.semitonesAt(absolute);
    if (!semitones) return note;
    let pitch = note + semitones;
    const [low, high] = this.ranges.get(channel) ?? [0, 127];
    while (pitch > high && pitch - 12 >= low) pitch -= 12;
    while (pitch < low && pitch + 12 <= high) pitch += 12;
    return clamp(pitch, 0, 127);
  }

  // ── passages ──────────────────────────────────────────────────────────

  /** Joining an answering phrase mid-bar must not inherit the pan or
   * level of the preceding solo. At the loop top the table sends them. */
  restoreMix(sectionId, variant, from, when) {
    const lanes = this.mix.get(sectionId + ':' + variant);
    if (!lanes || !this.active.has(sectionId)) return;
    const position = this.scorePosition(from + 1e-6);
    if (position < 1e-6 || position > this.loopSeconds - 1e-6) return;
    for (const lane of lanes.values()) {
      const point = lane.findLast((event) => event.onSeconds <= position);
      if (point) this.sendControl(point.channel, point.controller, point.value, when);
    }
  }

  /**
   * From context time `when` on, `sectionId` plays only events of `variant`
   * (null or an unknown name: it rests). Notes of the passage it leaves are
   * released at that moment.
   */
  setVariant(sectionId, variant, when = this.clock()) {
    if (!this.sectionIds.has(sectionId)) return;
    const timeline = this.variants.get(sectionId) ?? [];
    this.variants.set(sectionId, timeline);
    if (!this.transport.running || this.timer == null) {
      timeline.length = 0;
      timeline.push({ from: -Infinity, variant });
      return;
    }
    const from = this.absoluteAt(when) - 1e-6;
    while (timeline.length && timeline.at(-1).from >= from) timeline.pop();
    if (timeline.at(-1)?.variant === variant) return;
    timeline.push({ from, variant });
    this.restoreMix(sectionId, variant, from, when);
    this.sounding.forEach((voice) => {
      if (voice.sectionId === sectionId && voice.onAbsolute < from) voice.offAbsolute = Math.min(voice.offAbsolute, from);
    });
    // The look-ahead already passed `from` with the old passage; play the new one's share.
    if (from < this.cursor) this.emit(from, this.cursor, sectionId);
  }

  variantAt(sectionId, absolute) {
    const timeline = this.variants.get(sectionId);
    if (!timeline) return undefined;
    for (let index = timeline.length - 1; index >= 0; index -= 1) {
      if (timeline[index].from <= absolute) return timeline[index].variant;
    }
    return timeline[0]?.variant;
  }

  /**
   * Notes outside the written passages (a fill into a new passage, a crash on
   * arrival). `at` is an unwrapped transport position in score seconds.
   * @param {{ at: number, channel: number, sectionId: string, duration?: number, note?: number, velocity?: number, controller?: number, value?: number }[]} events
   * @param {{ sectionId: string, from: number, until: number, keep: Function }} [replacement]
   */
  scheduleOneShots(events, replacement) {
    if (replacement) {
      const { sectionId, from, until } = replacement;
      this.oneShots = this.oneShots.filter((shot) =>
        shot.sectionId !== sectionId || shot.at < from || shot.at > until);
      this.replacements.push(replacement);
    }
    this.oneShots.push(...events.filter(({ at }) => at > this.cursor));
    this.oneShots.sort((a, b) => a.at - b.at || Number(b.controller != null) - Number(a.controller != null));
  }

  /** Cancel only the unsounded part of a fill or an exchange. The owner of
   * a horn group may have changed, or an earlier lift may have been undone. */
  cancelFigures(matches, from = -Infinity) {
    this.oneShots = this.oneShots.filter((shot) => shot.at < from || !matches(shot));
    this.replacements = this.replacements.filter((window) => {
      if (window.until < from || !matches(window)) return true;
      if (window.from >= from) return false;
      window.until = from - 1e-6;
      return true;
    });
  }

  // ── soloist ───────────────────────────────────────────────────────────

  /**
   * A soloist who does not follow the transport (a cadenza): its notes
   * are given in context seconds and are sent when they come into the
   * look-ahead, whatever tempo the band is at. While it plays, its channel is
   * kept out of the conductor's dynamics: no expression changes, no velocity
   * scaling.
   * @param {{ on: number, off: number, channel: number, note: number, velocity: number }[]} notes channel 1-based
   */
  playSolo(notes, channel) {
    this.cancelSolo();
    this.soloChannel = channel - 1;
    this.solo = notes.filter((n) => !this.gm || !n.keyswitch)
      .sort((a, b) => a.on - b.on || Number(b.controller != null) - Number(a.controller != null));
    this.soloUntil = Math.max(this.clock(), ...notes.map((n) => n.off ?? n.on));
    this.send([CONTROL_CHANGE | this.soloChannel, CC_EXPRESSION, SOLO_EXPRESSION], this.solo[0]?.on ?? this.clock());
    this.emitSolo(this.clock() + this.lookAhead);
  }

  /** Drop what the soloist has not played yet and hand the channel back to the conductor. */
  cancelSolo({ silence = true, when = this.clock() } = {}) {
    if (this.soloChannel == null) return;
    const channel = this.soloChannel;
    if (silence && (this.solo.length || this.soloUntil > this.clock())) this.send([CONTROL_CHANGE | channel, CC_ALL_NOTES_OFF, 0], this.clock() + this.lookAhead + 0.02);
    if (!silence) {
      for (const { bytes, off } of this.soloOffs) this.send(bytes, Math.min(off, when));
    }
    this.soloOffs = [];
    this.solo = [];
    this.soloChannel = null;
    this.soloUntil = 0;
    // The soloist may have left the instrument on another articulation: the band sends its own again.
    this.keyswitches.delete(channel);
    if (this.lastExpression >= 0) this.send([CONTROL_CHANGE | channel, CC_EXPRESSION, this.channelExpression(channel)], when);
  }

  get soloRemaining() {
    return this.solo.length;
  }

  emitSolo(horizon) {
    this.soloOffs = this.soloOffs.filter(({ bytes, off }) => {
      if (off > horizon) return true;
      this.send(bytes, off);
      return false;
    });
    while (this.solo.length && this.solo[0].on <= horizon) {
      const { on, off, channel, note, velocity, keyswitch, controller, value, sectionId } = this.solo.shift();
      if (controller != null) {
        this.send([CONTROL_CHANGE | (channel - 1), controller, value], on);
        continue;
      }
      const sentAt = this.send([NOTE_ON | (channel - 1), note, clamp(Math.round(velocity), 1, 127)], on);
      const release = keyswitch ? Math.max(off, sentAt + MIN_KEYSWITCH_SECONDS) : off;
      const bytes = [NOTE_OFF | (channel - 1), note, 0];
      if (release <= horizon) this.send(bytes, release);
      else this.soloOffs.push({ bytes, off: release });
      if (!keyswitch && sectionId) this.onAttack?.({ sectionId, at: sentAt, velocity, kind: 'solo' });
    }
  }

  sendControl(channel, controller, value, time) {
    if (channel === this.soloChannel) return;
    if (controller === CC_EXPRESSION) this.expression.set(channel, value);
    const level = controller === CC_EXPRESSION ? this.channelExpression(channel) : value;
    this.send([CONTROL_CHANGE | channel, controller, level], time);
  }

  /** More than ten thousand note and envelope events share one sorted table.
   * Skip the elapsed portion instead of scanning all the other players at 50 Hz. */
  firstAfter(seconds) {
    let lo = 0;
    let hi = this.table.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.table[mid].onSeconds <= seconds) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** An eight-bar solo may interrupt the head after bar four. Its rhythm
   * section, mixer lanes and score all start at its own first bar. */
  scorePosition(absolute) {
    const start = this.soloStart;
    if (start != null && absolute >= start && absolute < start + this.loopSeconds) return absolute - start;
    return absolute % this.loopSeconds;
  }

  /** Send note-ons in (low, high], for one section or for all active ones. */
  emit(low, high, onlySection = null) {
    const { transport, loopSeconds } = this;
    const now = this.clock();
    // The stop timer fires on the bar line. The MIDI queue should not
    // already contain the next downbeat when that timer fires.
    high = Math.min(high, this.cutoffAt - 1e-6);
    if (high <= low) return;
    if (this.replacements.length) this.replacements = this.replacements.filter(({ until }) => until > low);
    if (!onlySection && this.oneShots.length) {
      this.oneShots = this.oneShots.filter((shot) => {
        if (shot.at > high) return true;
        const variant = this.variantAt(shot.sectionId, shot.at);
        if (shot.at > low && shot.at >= this.active.get(shot.sectionId)
            && variant !== null && !variant?.endsWith(':0') && (shot.variant == null || variant === shot.variant)
            && shot.channel - 1 !== this.soloChannel) {
          if (shot.controller != null) {
            this.sendControl(shot.channel - 1, shot.controller, shot.value, transport.timeOfAbsolute(shot.at, now));
          } else {
            this.play(shot.channel - 1, shot.note, shot.velocity, shot.sectionId, shot.at, shot.at + shot.duration,
              now, shot.keyswitch, shot.kind, shot.source, shot.respondsTo);
          }
        }
        return false;
      });
    }
    // The solo may straddle two ordinary loop iterations. Split the
    // look-ahead at its edges so each event belongs to exactly one clock.
    const start = this.soloStart;
    if (start == null || high < start || low >= start + loopSeconds) {
      this.emitScore(low, high, onlySection, now);
    } else {
      const end = start + loopSeconds;
      if (low < start) this.emitScore(low, start - 1e-8, onlySection, now);
      this.emitScore(Math.max(low, start - 1e-8), Math.min(high, end - 1e-8), onlySection, now, start);
      if (high >= end) this.emitScore(end - 1e-8, high, onlySection, now);
    }
  }

  emitScore(low, high, onlySection, now, origin = 0) {
    const { transport, loopSeconds } = this;
    const lastLoop = Math.floor((high - origin) / loopSeconds);
    for (let loop = Math.max(0, Math.floor((low - origin) / loopSeconds)); loop <= lastLoop; loop += 1) {
      const base = origin + loop * loopSeconds;
      for (let i = this.firstAfter(low - base - 1e-9); i < this.table.length; i++) {
        const event = this.table[i];
        const absolute = base + event.onSeconds;
        if (absolute > high) break;
        if (absolute <= low || (onlySection && event.sectionId !== onlySection)) continue;
        const from = this.active.get(event.sectionId);
        if (from === undefined || absolute < from) continue;
        if (event.variant !== undefined && event.variant !== this.variantAt(event.sectionId, absolute)) continue;
        if (!event.mixer && this.replacements.some(({ sectionId, from, until, keep, variant }) =>
          event.sectionId === sectionId && absolute >= from && absolute <= until
          && (variant == null || variant === event.variant) && !keep?.(event.note, absolute))) continue;
        if (event.controller != null) {
          this.sendControl(event.channel, event.controller, event.value, transport.timeOfAbsolute(absolute, now));
          continue;
        }
        this.play(event.channel, event.note, event.velocity, event.sectionId, absolute, base + event.offSeconds, now, event.keyswitch);
      }
    }
  }

  play(channel, writtenNote, written, sectionId, onAbsolute, offAbsolute, now, keyswitch, kind = 'score', source, respondsTo) {
    const onTime = this.transport.timeOfAbsolute(onAbsolute, now);
    const instrument = this.gm ? null : this.instruments[sectionId];
    const note = this.pitchAt(channel, writtenNote, onAbsolute) + (instrument?.offset ?? 0);
    // Retrigger a repeated pitch explicitly, including a kick or snare
    // caught by a gesture. Other pitches of a piano chord remain untouched.
    const prior = this.sounding.find((voice) => voice.channel === channel && voice.note === note);
    if (prior) {
      if (Math.abs(prior.onAbsolute - onAbsolute) < 1e-6) return;
      if (prior.onAbsolute < onAbsolute) {
        this.send([NOTE_OFF | channel, note, 0], Math.max(prior.onTime, onTime - 0.002));
        this.sounding.splice(this.sounding.indexOf(prior), 1);
      } else {
        offAbsolute = Math.min(offAbsolute, prior.onAbsolute - 0.002);
      }
    }
    keyswitch ??= instrument?.keyswitch;
    if (!this.gm && keyswitch != null && this.keyswitches.get(channel) !== keyswitch) {
      this.keyswitches.set(channel, keyswitch);
      const keyOn = this.send([NOTE_ON | channel, keyswitch, instrument?.velocity ?? 80], onTime - KEYSWITCH_LEAD);
      this.send([NOTE_OFF | channel, keyswitch, 0], Math.max(keyOn + MIN_KEYSWITCH_SECONDS, onTime - KEYSWITCH_LEAD / 3));
    }
    const velocity = clamp(Math.round(written * this.velocityScale()), 1, 127);
    const sentAt = this.send([NOTE_ON | channel, note, velocity], onTime);
    this.sounding.push({ channel, note, sectionId, onTime: sentAt, onAbsolute, offAbsolute });
    this.onAttack?.({ sectionId, at: sentAt, velocity, kind, source, respondsTo });
  }

  stop(sectionId, { when } = {}) {
    if (!this.active.delete(sectionId)) return;
    this.cancelFigures((event) => event.sectionId === sectionId);
    const at = Math.max(when ?? 0, this.clock());
    this.sounding = this.sounding.filter((voice) => {
      if (voice.sectionId !== sectionId) return true;
      this.send([NOTE_OFF | voice.channel, voice.note, 0], Math.max(at, voice.onTime));
      return false;
    });
    if (!this.active.size) this.stopPump();
  }

  stopAll() {
    [...this.active.keys()].forEach((sectionId) => this.stop(sectionId));
    this.stopPump();
    this.silence();
    this.cutoffAt = Infinity;
    this.soloStart = null;
    this.oneShots = [];
    this.replacements = [];
    this.cancelSolo({ silence: false });
    this.keyswitches.clear();
    this.expression.clear();
    // Whatever each section was set to, and the key, stay set for the next start.
    this.shifts = [{ from: -Infinity, semitones: this.shifts.at(-1).semitones }];
    this.variants.forEach((timeline, sectionId) =>
      this.variants.set(sectionId, timeline.slice(-1).map(({ variant }) => ({ from: -Infinity, variant }))));
  }

  /** All-notes-off after anything already queued in the port has played. */
  silence() {
    if (!this.output) return;
    const at = this.clock() + this.lookAhead + 0.02;
    // If Play follows Stop immediately, the previous panic must finish
    // before the articulation key of the next take.
    this.earliestStart = at + KEYSWITCH_LEAD + 0.002;
    CHANNELS.forEach((channel) => this.send([CONTROL_CHANGE | channel, CC_ALL_NOTES_OFF, 0], at));
  }

  stopPump() {
    if (this.timer != null) this.timers.clear(this.timer);
    this.timer = null;
  }

  setTempo() {
    // Picked up from the transport on the next pump.
  }

  /**
   * Velocity changes the timbre, so the conductor only nudges it: scaling it
   * hard would pin the loudest notes at 127 and flatten the written dynamics.
   * Most of the volume gesture goes through expression (CC11) instead.
   */
  velocityScale() {
    return 0.78 + 0.3 * this.volume;
  }

  setVolume(volume) {
    this.volume = volume;
    this.sendExpression(false);
  }

  channelExpression(channel) {
    const level = this.lastExpression < 0 ? 127 : this.lastExpression;
    return Math.round((this.expression.get(channel) ?? 127) * level / 127);
  }

  sendExpression(force) {
    if (!this.output) return;
    const value = Math.round(45 + 82 * this.volume);
    if (!force && Math.abs(value - this.lastExpression) < 2) return;
    this.lastExpression = value;
    const now = this.clock();
    CHANNELS.forEach((channel) => {
      if (channel !== this.soloChannel) this.send([CONTROL_CHANGE | channel, CC_EXPRESSION, this.channelExpression(channel)], now);
    });
  }

  activeTrackIds() {
    return [...this.active.keys()];
  }

  debugSnapshot() {
    return {
      port: this.output?.name ?? null,
      activeSections: this.activeTrackIds(),
      soundingVoices: this.sounding.length,
      sentCount: this.sentCount,
      soloRemaining: this.solo.length,
      loopSeconds: this.loopSeconds,
    };
  }

  async dispose() {
    this.stopAll();
    if (this.access) this.access.onstatechange = null;
    this.access = null;
    this.output = null;
    await this.local.dispose();
  }
}
