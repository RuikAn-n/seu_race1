import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import soundTouchProcessorUrl from '@soundtouchjs/audio-worklet/processor?url';
import { PASSAGE_CROSSFADE, RECORDED_BAND_BASE, RECORDED_BAND_MANIFEST } from '../config/recordedBand.js';
import { clamp, wrapTime } from '../lib/math.js';

const PARAM_TIME_CONSTANT = 0.015;
const LOOP_TOLERANCE = 0.01;

/**
 * Plays the big band from stems recorded in Logic Pro: one audio loop per
 * section and passage (docs/recorded-band.md). Same interface as
 * MidiRenderer, so the session, transport, scheduler and every gesture work
 * unchanged: a section changes passage with setVariant() on the bar line, and
 * all stems follow the conductor's tempo.
 *
 *   per section: BufferSource(loop, playbackRate = tempo) ─► Gain ─┐
 *                                                                  ├─► bus ─► SoundTouch ─► master ─► out
 *
 * Every stem plays at the tempo by resampling; one SoundTouch on the bus
 * puts the pitch back (as in StemRenderer). Tempo changes are applied as steps
 * at the instant the transport changes tempo, so the stems never drift from it
 * and a passage joining mid-play lines up with the ones already sounding.
 *
 * Times are on the performance.now() clock, like MidiRenderer, because the
 * count-in and beat following compare them with camera timestamps.
 *
 * Not reproduced from the live band: the drummer's fill and crash into a
 * new intensity tier (scheduleOneShots), and per-note dynamics (the volume
 * gesture scales the whole band).
 */
export class RecordedBandRenderer {
  constructor({ sections, transport, loopSeconds, manifestUrl = RECORDED_BAND_MANIFEST, baseUrl = RECORDED_BAND_BASE, clock = () => performance.now() / 1000 }) {
    this.sectionIds = sections.map((section) => section.id);
    this.transport = transport;
    this.loopSeconds = loopSeconds;
    this.manifestUrl = manifestUrl;
    this.baseUrl = baseUrl;
    this.clock = clock;

    this.manifest = null;
    this.manifestRequest = null;
    this.context = null;
    this.master = null;
    this.bus = null;
    this.soundTouch = null;
    this.registration = null;
    this.buffers = new Map(); // `${sectionId}|${variant}` -> AudioBuffer
    this.pending = new Map();
    this.variants = new Map(); // sectionId -> variant it plays (null: rests)
    this.active = new Set(); // sections started
    this.sources = new Map(); // sectionId -> { source, gain, variant, startAt, offset }
    this.tempo = 1;
    this.volume = 1;
  }

  get now() {
    return this.clock();
  }

  // ── stems ─────────────────────────────────────────────────────────────

  /** Whether stems have been prepared; reads the manifest once. */
  async available() {
    try {
      await this.loadManifest();
      return true;
    } catch {
      return false;
    }
  }

  loadManifest() {
    this.manifestRequest ??= fetch(this.manifestUrl)
      .then((response) => {
        if (!response.ok) throw new Error(`No recorded band (${response.status})`);
        return response.json();
      })
      .then((manifest) => {
        if (Math.abs(manifest.loopSeconds - this.loopSeconds) > LOOP_TOLERANCE) {
          throw new Error(`Recorded stems loop ${manifest.loopSeconds}s, the band ${this.loopSeconds}s; prepare them again`);
        }
        this.manifest = manifest;
        return manifest;
      })
      .catch((error) => {
        this.manifestRequest = null;
        throw error;
      });
    return this.manifestRequest;
  }

  stemFiles(sectionId) {
    return Object.entries(this.manifest?.stems?.[sectionId] ?? {});
  }

  ensureContext() {
    if (!this.context || this.context.state === 'closed') {
      const context = new AudioContext({ latencyHint: 'interactive' });
      this.master = context.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(context.destination);
      this.bus = context.createGain();
      this.context = context;
      this.soundTouch = null;
      this.registration = null;
    }
    return this.context;
  }

  async ready() {
    await this.loadManifest();
    const context = this.ensureContext();
    this.registration ??= SoundTouchNode.register(context, soundTouchProcessorUrl);
    await this.registration;
    if (!this.soundTouch) {
      this.soundTouch = new SoundTouchNode({ context });
      this.soundTouch.playbackRate.value = this.tempo;
      this.soundTouch.pitch.value = 1;
      this.bus.connect(this.soundTouch);
      this.soundTouch.connect(this.master);
    }
    if (context.state === 'suspended') await context.resume();
    return this;
  }

  isLoaded(sectionId) {
    const files = this.stemFiles(sectionId);
    return files.length > 0 && files.every(([variant]) => this.buffers.has(`${sectionId}|${variant}`));
  }

  /** Decode every passage of a section (both choruses, all levels). */
  async load(sectionId) {
    await this.loadManifest();
    const context = this.ensureContext();
    await Promise.all(this.stemFiles(sectionId).map(([variant, file]) => {
      const key = `${sectionId}|${variant}`;
      if (this.buffers.has(key)) return this.buffers.get(key);
      if (!this.pending.has(key)) {
        this.pending.set(key, fetch(`${this.baseUrl}/${file}`)
          .then((response) => {
            if (!response.ok) throw new Error(`Unable to load ${file}`);
            return response.arrayBuffer();
          })
          .then((data) => context.decodeAudioData(data))
          .then((buffer) => {
            if (Math.abs(buffer.duration - this.loopSeconds) > LOOP_TOLERANCE) {
              console.warn(`[RecordedBand] ${file} is ${buffer.duration.toFixed(3)}s, the loop ${this.loopSeconds.toFixed(3)}s`);
            }
            this.buffers.set(key, buffer);
            return buffer;
          })
          .finally(() => this.pending.delete(key)));
      }
      return this.pending.get(key);
    }));
  }

  // ── playback ──────────────────────────────────────────────────────────

  /** Context time of a time on our clock. */
  contextTime(time) {
    return this.context.currentTime + (time - this.clock());
  }

  /** Start `sectionId` so that at `when` it plays score position `position`, on the passage it is set to. */
  start(sectionId, position, when) {
    if (!this.sectionIds.includes(sectionId) || !this.context || !this.soundTouch) return false;
    this.active.add(sectionId);
    this.play(sectionId, this.variants.get(sectionId), position, when);
    return true;
  }

  play(sectionId, variant, position, when) {
    this.release(sectionId, when);
    // Level 0 ("A:0") has no recording: the section rests.
    if (!variant || !this.manifest?.stems?.[sectionId]?.[variant]) return;
    const buffer = this.buffers.get(`${sectionId}|${variant}`);
    if (!buffer) {
      console.warn(`[RecordedBand] ${sectionId} ${variant} is not loaded`);
      return;
    }
    const { context } = this;
    const scheduled = this.contextTime(when);
    const startAt = Math.max(scheduled, context.currentTime);
    // Starting late: begin further into the loop, so the stem stays on the beat.
    const offset = wrapTime(position + (startAt - scheduled) * this.tempo, buffer.duration);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopEnd = buffer.duration;
    source.playbackRate.setValueAtTime(this.tempo, context.currentTime);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(1, startAt + PASSAGE_CROSSFADE);
    source.connect(gain);
    gain.connect(this.bus);
    source.start(startAt, offset);
    this.sources.set(sectionId, { source, gain, variant, startAt, offset });
  }

  /** Fade out what a section is playing, from `when` on. */
  release(sectionId, when = this.clock()) {
    const entry = this.sources.get(sectionId);
    if (!entry) return;
    this.sources.delete(sectionId);
    const { context } = this;
    if (!context || context.state === 'closed') return;
    const at = Math.max(this.contextTime(when), context.currentTime);
    const param = entry.gain.gain;
    param.cancelScheduledValues(at);
    param.setValueAtTime(at <= context.currentTime ? param.value : 1, at);
    param.linearRampToValueAtTime(0, at + PASSAGE_CROSSFADE);
    try {
      entry.source.stop(at + PASSAGE_CROSSFADE + 0.005);
    } catch {
      // already stopped
    }
  }

  /** From `when` on, `sectionId` plays `variant` (null: it rests). */
  setVariant(sectionId, variant, when = this.clock()) {
    const previous = this.variants.get(sectionId);
    this.variants.set(sectionId, variant);
    if (previous === variant || !this.active.has(sectionId) || !this.transport.running) return;
    const now = this.clock();
    this.play(sectionId, variant, this.transport.positionAt(when, now), when);
  }

  /** The live band's drum fills have no recording; they are left out. */
  scheduleOneShots() {}

  stop(sectionId, { when } = {}) {
    this.active.delete(sectionId);
    this.release(sectionId, when);
  }

  stopAll() {
    [...this.active].forEach((sectionId) => this.stop(sectionId));
  }

  setTempo(tempo) {
    this.tempo = tempo;
    const { context } = this;
    if (!context) return;
    const now = context.currentTime;
    // A step, at the same instant as the transport: smoothing it would let the stems drift from the beat.
    this.sources.forEach(({ source }) => source.playbackRate.setValueAtTime(tempo, now));
    this.soundTouch?.playbackRate.setValueAtTime(tempo, now);
  }

  setVolume(volume) {
    this.volume = clamp(volume, 0, 1);
    if (this.context) this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, PARAM_TIME_CONSTANT);
  }

  activeTrackIds() {
    return [...this.active];
  }

  debugSnapshot() {
    return {
      manifest: Boolean(this.manifest),
      loaded: this.buffers.size,
      contextState: this.context?.state ?? null,
      playing: [...this.sources.entries()].map(([sectionId, { variant, startAt, offset }]) => ({ sectionId, variant, startAt, offset })),
      loopSeconds: this.loopSeconds,
    };
  }

  async dispose() {
    this.active.clear();
    this.sources.forEach(({ source }) => {
      try {
        source.stop();
      } catch {
        // already stopped
      }
    });
    this.sources.clear();
    const { context } = this;
    this.context = null;
    this.soundTouch = null;
    this.registration = null;
    if (context && context.state !== 'closed') await context.close();
  }
}
