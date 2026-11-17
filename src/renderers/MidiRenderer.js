import { clamp } from '../lib/math.js';

const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;
const CONTROL_CHANGE = 0xb0;
const CC_EXPRESSION = 11;
const CC_ALL_NOTES_OFF = 123;
const CHANNELS = Array.from({ length: 16 }, (_, index) => index);

/**
 * Prefer the macOS IAC bus (its name is localized: "IAC驱动程序 总线1"), then
 * a built-in port such as the browser sampler, then whatever is there.
 */
export const pickPort = (ports) =>
  ports.find((port) => /iac/i.test(port.name)) ?? ports.find((port) => port.virtual) ?? ports[0] ?? null;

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
 * whatever listens on that port: Logic Pro through the IAC bus, or the
 * built-in sampler (renderers/sampler/SamplerPort.js), offered as a port of
 * its own so it works without Web MIDI.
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
 */
const KEYSWITCH_LEAD = 0.03;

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
    virtualOutputs = [],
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
    this.oneShots = [];
    this.transport = transport;
    this.loopSeconds = loopSeconds;
    this.lookAhead = lookAhead;
    this.intervalMs = intervalMs;
    this.requestAccess = requestAccess;
    this.timers = timers;
    this.clock = clock;
    /** Ports that live in the page (same interface as a MIDIOutput), listed before the Web MIDI ones. */
    this.virtualOutputs = virtualOutputs;
    this.accessFailed = false;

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
  }

  static get supported() {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  get now() {
    return this.clock();
  }

  // ── ports ─────────────────────────────────────────────────────────────

  /**
   * Ask for Web MIDI once. Without it (unsupported, or refused) the built-in
   * ports still work; only with none of those does connecting fail.
   */
  async connect() {
    if (!this.access && !this.accessFailed) {
      try {
        this.access = await this.requestAccess();
        this.access.onstatechange = () => {
          if (this.output && this.output.state === 'disconnected') this.output = null;
          this.onPortsChanged?.();
        };
      } catch (error) {
        if (!this.virtualOutputs.length) throw error;
        console.warn('[MidiRenderer] Web MIDI unavailable, using built-in ports only:', error);
        this.accessFailed = true;
      }
    }
    if (!this.output) this.selectPort(pickPort(this.listPorts())?.id);
    return this.listPorts();
  }

  /** Built-in ports first, then the Web MIDI outputs. */
  listPorts() {
    const builtIn = this.virtualOutputs.map(({ id, name }) => ({ id, name, virtual: true }));
    if (!this.access) return builtIn;
    return [...builtIn, ...[...this.access.outputs.values()].map(({ id, name }) => ({ id, name }))];
  }

  selectPort(id) {
    this.silence();
    const builtIn = this.virtualOutputs.find((port) => port.id === id);
    this.output = (id && (builtIn ?? this.access?.outputs.get(id))) || null;
    return this.portId;
  }

  get portId() {
    return this.output?.id ?? null;
  }

  // ── renderer interface ────────────────────────────────────────────────

  async ready() {
    if (!this.output) throw new Error('No MIDI output selected');
    // A built-in port loads its sounds here (and starts audio) before the first note.
    await this.output.prepare?.();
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
    this.variants.forEach((timeline) => {
      while (timeline.length > 1 && timeline[1].from <= horizon) timeline.shift();
    });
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

  play(channel, note, written, sectionId, onAbsolute, offAbsolute, now, keyswitch) {
    const onTime = this.transport.timeOfAbsolute(onAbsolute, now);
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
    this.keyswitches.clear();
    // Whatever each section was set to stays set for the next start.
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
    CHANNELS.forEach((channel) => this.send([CONTROL_CHANGE | channel, CC_EXPRESSION, value], now));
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
