import { SoundTouchNode } from '@soundtouchjs/audio-worklet';
import soundTouchProcessorUrl from './bufferedSoundTouch.worklet.js?worker&url';
import { clamp, wrapTime } from '../lib/math.js';
import { rateAt } from '../transport/tempoRamp.js';

const FADE_SECONDS = 0.012;
const PARAM_TIME_CONSTANT = 0.015;

function scheduleRate(param, tempo, at, ramp) {
  param.cancelScheduledValues(at);
  if (!ramp || at >= ramp.end) {
    param.setValueAtTime(tempo, at);
    return;
  }
  param.setValueAtTime(rateAt(ramp, at), at);
  for (const point of ramp.points) {
    if (point.time > at) param.linearRampToValueAtTime(point.rate, point.time);
  }
}

/**
 * Renders pre-recorded loop stems.
 *
 * Graph:
 *   per track: BufferSource(loop, playbackRate=tempo) ─► Gain ─┐
 *                                                              ├─► bus ─► SoundTouch (pitch compensation) ─► master ─► out
 *   per track: ...                                           ──┘
 *
 * All stems share one tempo, so a single SoundTouch time-stretcher on the
 * summed bus replaces the original one-per-track instances. CPU cost of
 * pitch compensation no longer grows with the number of tracks.
 *
 * The renderer owns no transport state: callers pass the score position and
 * context time for every start, so all timing decisions live in one place.
 */
export class StemRenderer {
  constructor({ tracks, loopSeconds }) {
    this.tracks = new Map(tracks.map((track) => [track.id, track]));
    this.loopSeconds = loopSeconds;
    this.context = null;
    this.master = null;
    this.bus = null;
    this.soundTouch = null;
    this.registration = null;
    this.buffers = new Map();
    this.pending = new Map();
    this.sources = new Map();
    this.tempo = 1;
    this.volume = 1;
  }

  ensureContext() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('Web Audio API unavailable');

    if (!this.context || this.context.state === 'closed') {
      const context = new AudioContextClass();
      const master = context.createGain();
      master.gain.value = 1;
      master.connect(context.destination);
      const bus = context.createGain();
      bus.gain.value = 1;
      this.context = context;
      this.master = master;
      this.bus = bus;
      this.soundTouch = null;
      this.registration = null;
    }
    return this.context;
  }

  /** Context plus the time-stretch bus, ready to play. */
  async ready() {
    const context = this.ensureContext();
    if (!this.registration) this.registration = SoundTouchNode.register(context, soundTouchProcessorUrl);
    await this.registration;
    if (!this.soundTouch) {
      const soundTouch = new SoundTouchNode({ context });
      soundTouch.playbackRate.value = this.tempo;
      soundTouch.pitch.value = 1;
      this.bus.connect(soundTouch);
      soundTouch.connect(this.master);
      this.soundTouch = soundTouch;
    }
    await context.resume();
    return context;
  }

  get now() {
    return this.context?.currentTime ?? performance.now() / 1000;
  }

  isLoaded(trackId) {
    return this.buffers.has(trackId);
  }

  /** Decoded buffers are context-independent and survive context recreation. */
  load(trackId) {
    if (this.buffers.has(trackId)) return Promise.resolve(this.buffers.get(trackId));
    if (this.pending.has(trackId)) return this.pending.get(trackId);

    const track = this.tracks.get(trackId);
    const context = this.ensureContext();
    const request = fetch(track.src)
      .then((response) => {
        if (!response.ok) throw new Error(`Unable to load ${track.name}`);
        return response.arrayBuffer();
      })
      .then((data) => context.decodeAudioData(data))
      .then((buffer) => {
        if (Math.abs(buffer.duration - this.loopSeconds) > 0.005) {
          console.warn(
            `[StemRenderer] ${track.name}: buffer is ${buffer.duration.toFixed(4)}s, ` +
              `loop is ${this.loopSeconds.toFixed(4)}s. Re-run scripts/prepare_loops.py.`,
          );
        }
        this.buffers.set(trackId, buffer);
        return buffer;
      })
      .finally(() => this.pending.delete(trackId));

    this.pending.set(trackId, request);
    return request;
  }

  targetGain(track) {
    return clamp(this.volume * track.gain, 0, 1);
  }

  /** Start `trackId` so that at context time `when` it plays score position `position`. */
  start(trackId, position, when, ramp = null) {
    const context = this.context;
    const buffer = this.buffers.get(trackId);
    const track = this.tracks.get(trackId);
    if (!context || !this.soundTouch || !buffer || !track) return false;

    if (this.sources.has(trackId)) this.stop(trackId, { immediate: true });

    const startAt = Math.max(when, context.currentTime);
    const loopEnd = Math.min(buffer.duration, this.loopSeconds);
    const offset = wrapTime(position, loopEnd);
    const source = context.createBufferSource();
    const gain = context.createGain();

    source.buffer = buffer;
    source.loop = true;
    source.loopStart = 0;
    source.loopEnd = loopEnd;
    scheduleRate(source.playbackRate, this.tempo, startAt, ramp);
    if (this.sources.size === 0) scheduleRate(this.soundTouch.playbackRate, this.tempo, startAt, ramp);
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(this.targetGain(track), startAt + FADE_SECONDS);

    source.connect(gain);
    gain.connect(this.bus);
    source.start(startAt, offset);

    this.sources.set(trackId, { track, source, gain, startAt, offset });
    return true;
  }

  /** Fade out and stop. `when` defaults to now. */
  stop(trackId, { when, immediate = false } = {}) {
    const entry = this.sources.get(trackId);
    if (!entry) return;
    this.sources.delete(trackId);

    const context = this.context;
    if (!context || context.state === 'closed') {
      try {
        entry.source.stop();
      } catch {
        // already stopped
      }
      return;
    }

    const at = Math.max(when ?? context.currentTime, context.currentTime);
    const fade = immediate ? 0.001 : FADE_SECONDS;
    const param = entry.gain.gain;
    param.cancelScheduledValues(at);
    param.setValueAtTime(at <= context.currentTime ? param.value : this.targetGain(entry.track), at);
    param.linearRampToValueAtTime(0, at + fade);
    try {
      entry.source.stop(at + fade + 0.002);
    } catch {
      // already stopped
    }
  }

  stopAll(options) {
    [...this.sources.keys()].forEach((trackId) => this.stop(trackId, options));
  }

  setTempo(tempo, ramp = null) {
    if (tempo === this.tempo) return;
    this.tempo = tempo;
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    this.sources.forEach(({ source, startAt }) => scheduleRate(source.playbackRate, tempo, Math.max(now, startAt), ramp));
    if (this.soundTouch) scheduleRate(this.soundTouch.playbackRate, tempo, now, ramp);
  }

  setVolume(volume) {
    this.volume = volume;
    const context = this.context;
    if (!context) return;
    const now = context.currentTime;
    this.sources.forEach(({ track, gain }) =>
      gain.gain.setTargetAtTime(this.targetGain(track), now, PARAM_TIME_CONSTANT),
    );
  }

  activeTrackIds() {
    return [...this.sources.keys()];
  }

  /** Scheduling facts used by e2e tests to verify sample alignment. */
  debugSnapshot() {
    return {
      sampleRate: this.context?.sampleRate ?? null,
      loopSeconds: this.loopSeconds,
      sources: [...this.sources.entries()].map(([trackId, { startAt, offset, source }]) => ({
        trackId,
        startAt,
        offset,
        loopEnd: source.loopEnd,
        bufferDuration: source.buffer?.duration ?? null,
      })),
    };
  }

  async dispose() {
    this.stopAll({ immediate: true });
    const context = this.context;
    this.context = null;
    this.soundTouch = null;
    this.registration = null;
    if (context && context.state !== 'closed') await context.close();
  }
}
