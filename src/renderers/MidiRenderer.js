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
 * Plays the score through a Web MIDI output; the sound itself comes from
 * whatever listens on that port (Logic Pro through the IAC bus).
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
/** Expression a soloist plays at: a fixed level, loud enough to stand out over the band. */
const SOLO_EXPRESSION = 118;

export class MidiRenderer {
  constructor({
    sections,
    events,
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
    this.variants = new Map(); // sectionId -> [{ from: absolute, variant }], oldest first
    this.keyswitches = new Map(); // channel -> articulation key last sent
    this.shifts = [{ from: -Infinity, semitones: 0 }]; // the key, as [{ from: absolute, semitones }]
    this.ranges = new Map(Object.entries(ranges).map(([channel, range]) => [Number(channel) - 1, range]));
    this.unpitched = new Set(unpitched.map((channel) => channel - 1));
    this.pitchedSections = new Set(this.table.filter(({ channel }) => !this.unpitched.has(channel)).map(({ sectionId }) => sectionId));
    this.oneShots = [];
    // A soloist playing on its own clock: notes in context time, not score time.
    this.solo = [];
    this.soloChannel = null;
    this.transport = transport;
    this.loopSeconds = loopSeconds;
    this.lookAhead = lookAhead;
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

  async connect() {
    if (!this.access) {
      this.access = await this.requestAccess();
      this.access.onstatechange = () => {
        if (this.output && this.output.state === 'disconnected') this.output = null;
        this.onPortsChanged?.();
      };
    }
    if (!this.output) this.selectPort(pickPort(this.listPorts())?.id);
    return this.listPorts();
  }

  listPorts() {
    if (!this.access) return [];
    return [...this.access.outputs.values()].map(({ id, name }) => ({ id, name }));
  }

  selectPort(id) {
    this.silence();
    this.output = (id && this.access?.outputs.get(id)) || null;
    return this.portId;
  }

  get portId() {
    return this.output?.id ?? null;
  }

  // ── renderer interface ────────────────────────────────────────────────

  async ready() {
    if (!this.output) throw new Error('No MIDI output selected');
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
    this.output?.send(bytes, Math.max(time, this.clock()) * 1000);
    this.sentCount += 1;
    if (!this.tap) return;
    // The take only listens: whatever goes wrong there, the band keeps playing.
    try {
      this.tap(bytes, time);
    } catch (error) {
      console.error('[MidiRenderer] recording tap failed', error);
    }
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
    const horizon = this.absoluteAt(now + this.lookAhead);

    this.sounding = this.sounding.filter((voice) => {
      if (voice.offAbsolute > horizon) return true;
      const off = transport.timeOfAbsolute(voice.offAbsolute, now);
      this.send([NOTE_OFF | voice.channel, voice.note, 0], Math.max(off, voice.onTime));
      return false;
    });

    this.emit(this.cursor, horizon);
    this.cursor = horizon;
    this.emitSolo(now + this.lookAhead);
    this.variants.forEach((timeline) => {
      while (timeline.length > 1 && timeline[1].from <= horizon) timeline.shift();
    });
    while (this.shifts.length > 1 && this.shifts[1].from <= horizon) this.shifts.shift();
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
   * @param {{ at: number, duration: number, channel: number, note: number, velocity: number, sectionId: string }[]} notes
   */
  scheduleOneShots(notes) {
    this.oneShots.push(...notes.filter(({ at }) => at > this.cursor));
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
    this.solo = [...notes].sort((a, b) => a.on - b.on);
    this.send([CONTROL_CHANGE | this.soloChannel, CC_EXPRESSION, SOLO_EXPRESSION], this.clock());
    this.emitSolo(this.clock() + this.lookAhead);
  }

  /** Drop what the soloist has not played yet and hand the channel back to the conductor. */
  cancelSolo({ silence = true } = {}) {
    if (this.soloChannel == null) return;
    const channel = this.soloChannel;
    if (silence && this.solo.length) this.send([CONTROL_CHANGE | channel, CC_ALL_NOTES_OFF, 0], this.clock() + this.lookAhead + 0.02);
    this.solo = [];
    this.soloChannel = null;
    // The soloist may have left the instrument on another articulation: the band sends its own again.
    this.keyswitches.delete(channel);
    if (this.lastExpression >= 0) this.send([CONTROL_CHANGE | channel, CC_EXPRESSION, this.lastExpression], this.clock());
  }

  get soloRemaining() {
    return this.solo.length;
  }

  emitSolo(horizon) {
    while (this.solo.length && this.solo[0].on <= horizon) {
      const { on, off, channel, note, velocity } = this.solo.shift();
      this.send([NOTE_ON | (channel - 1), note, clamp(Math.round(velocity), 1, 127)], on);
      this.send([NOTE_OFF | (channel - 1), note, 0], off);
    }
  }

  /** Send note-ons in (low, high], for one section or for all active ones. */
  emit(low, high, onlySection = null) {
    const { transport, loopSeconds } = this;
    const now = this.clock();
    if (!onlySection && this.oneShots.length) {
      this.oneShots = this.oneShots.filter((shot) => {
        if (shot.at > high) return true;
        if (shot.at > low && this.active.has(shot.sectionId)) {
          this.play(shot.channel - 1, shot.note, shot.velocity, shot.sectionId, shot.at, shot.at + shot.duration, now);
        }
        return false;
      });
    }
    const lastLoop = Math.floor(high / loopSeconds);
    for (let loop = Math.max(0, Math.floor(low / loopSeconds)); loop <= lastLoop; loop += 1) {
      const base = loop * loopSeconds;
      for (const event of this.table) {
        if (onlySection && event.sectionId !== onlySection) continue;
        const absolute = base + event.onSeconds;
        if (absolute <= low || absolute > high) continue;
        const from = this.active.get(event.sectionId);
        if (from === undefined || absolute < from) continue;
        if (event.variant !== undefined && event.variant !== this.variantAt(event.sectionId, absolute)) continue;
        this.play(event.channel, event.note, event.velocity, event.sectionId, absolute, base + event.offSeconds, now, event.keyswitch);
      }
    }
  }

  play(channel, writtenNote, written, sectionId, onAbsolute, offAbsolute, now, keyswitch) {
    const onTime = this.transport.timeOfAbsolute(onAbsolute, now);
    const note = this.pitchAt(channel, writtenNote, onAbsolute);
    if (keyswitch != null && this.keyswitches.get(channel) !== keyswitch) {
      this.keyswitches.set(channel, keyswitch);
      this.send([NOTE_ON | channel, keyswitch, 80], onTime - KEYSWITCH_LEAD);
      this.send([NOTE_OFF | channel, keyswitch, 0], onTime - KEYSWITCH_LEAD / 3);
    }
    const velocity = clamp(Math.round(written * this.velocityScale()), 1, 127);
    this.send([NOTE_ON | channel, note, velocity], onTime);
    this.sounding.push({ channel, note, sectionId, onTime, onAbsolute, offAbsolute });
  }

  stop(sectionId, { when } = {}) {
    if (!this.active.delete(sectionId)) return;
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
    this.oneShots = [];
    this.cancelSolo({ silence: false });
    this.keyswitches.clear();
    // Whatever each section was set to, and the key, stay set for the next start.
    this.shifts = [{ from: -Infinity, semitones: this.shifts.at(-1).semitones }];
    this.variants.forEach((timeline, sectionId) =>
      this.variants.set(sectionId, timeline.slice(-1).map(({ variant }) => ({ from: -Infinity, variant }))));
  }

  /** All-notes-off after anything already queued in the port has played. */
  silence() {
    if (!this.output) return;
    const at = this.clock() + this.lookAhead + 0.02;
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

  sendExpression(force) {
    if (!this.output) return;
    const value = Math.round(45 + 82 * this.volume);
    if (!force && Math.abs(value - this.lastExpression) < 2) return;
    this.lastExpression = value;
    const now = this.clock();
    CHANNELS.forEach((channel) => {
      if (channel !== this.soloChannel) this.send([CONTROL_CHANGE | channel, CC_EXPRESSION, value], now);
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
  }
}
