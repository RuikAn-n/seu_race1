import { wrapTime } from '../lib/math.js';
import { secondsToBBT } from './musicalTime.js';
import { createTempoRamp, rateAt } from './tempoRamp.js';

/**
 * Looping transport measured in score seconds (position at base tempo).
 *
 * The transport has no clock of its own: every method takes `now` in the
 * audio-context timebase, which keeps it deterministic and unit-testable.
 * Tempo changes integrate the elapsed time at the *old* rate first, so
 * position never jumps when the conductor speeds up or slows down.
 */
export class Transport {
  constructor(project, duration) {
    this.project = project;
    this.duration = duration;
    this.position = 0;
    // Unwrapped score distance travelled since start(); lets the scheduler
    // target a boundary that lies beyond the loop wrap.
    this.absolute = 0;
    this.clock = 0;
    this.running = false;
    this.tempo = 1;
    this.ramp = null;
  }

  /** Each sound engine has its own form length; changing it rewinds. */
  setDuration(duration) {
    this.duration = duration;
    this.position = 0;
    this.absolute = 0;
  }

  advance(now) {
    if (!this.running) return this.position;
    if (now <= this.clock) return this.position;
    const travelled = this.distanceBetween(this.clock, now);
    this.absolute += travelled;
    this.position = wrapTime(this.position + travelled, this.duration);
    this.clock = now;
    return this.position;
  }

  tempoAt(time) {
    return this.ramp ? rateAt(this.ramp, time) : this.tempo;
  }

  distanceBetween(start, end) {
    if (!this.ramp || start >= this.ramp.end) return (end - start) * this.tempo;
    let distance = 0;
    let time = start;
    let rate = this.tempoAt(time);
    for (const point of this.ramp.points) {
      if (point.time <= time || point.time >= end) continue;
      distance += (point.time - time) * (rate + point.rate) / 2;
      time = point.time;
      rate = point.rate;
    }
    return distance + (end - time) * (rate + this.tempoAt(end)) / 2;
  }

  setTempo(tempo, now, transition = 0) {
    if (tempo === this.tempo) return this.ramp;
    if (this.running) this.advance(now);
    const from = this.tempoAt(now);
    this.tempo = tempo;
    this.ramp = this.running && transition > 0 ? createTempoRamp(from, tempo, now, transition) : null;
    return this.ramp;
  }

  /**
   * Start at `when` (>= now): at that instant the audio plays the current
   * position exactly, so a start from 0 keeps the downbeat. The transport is
   * anchored to that same (position, when) pair, so later joins computed from
   * `advance()` line up with the audio. Returns the start position.
   */
  start(now, when) {
    this.ramp = null;
    this.absolute = this.position;
    this.clock = when;
    this.running = true;
    return this.position;
  }

  stop(now, reset = false) {
    const position = reset ? 0 : this.advance(now);
    this.running = false;
    this.ramp = null;
    this.position = position;
    this.clock = 0;
    return position;
  }

  /** Score position at a future context time using the current tempo schedule. */
  positionAt(when, now, from = this.advance(now)) {
    const base = Math.max(now, this.clock);
    return wrapTime(from + this.distanceBetween(base, Math.max(when, base)), this.duration);
  }

  timeForDistance(distance, start) {
    let time = start;
    let rate = this.tempoAt(time);
    for (const point of this.ramp?.points ?? []) {
      if (point.time <= time) continue;
      const duration = point.time - time;
      const segmentDistance = duration * (rate + point.rate) / 2;
      if (distance <= segmentDistance) {
        const slope = (point.rate - rate) / duration;
        return time + 2 * distance / (rate + Math.sqrt(rate * rate + 2 * slope * distance));
      }
      distance -= segmentDistance;
      time = point.time;
      rate = point.rate;
    }
    return time + distance / this.tempo;
  }

  /**
   * Context time at which the transport reaches `targetPosition` (score
   * seconds, may be >= duration to mean "after the wrap"), given the current
   * tempo. Returns `now` if the target has already passed.
   */
  timeOf(targetPosition, now) {
    const position = this.advance(now);
    let delta = targetPosition - position;
    if (delta < 0) delta += this.duration;
    return this.timeForDistance(delta, Math.max(now, this.clock));
  }

  /** Context time at which the unwrapped position reaches `targetAbsolute`. */
  timeOfAbsolute(targetAbsolute, now) {
    this.advance(now);
    const base = Math.max(now, this.clock);
    return this.timeForDistance(Math.max(0, targetAbsolute - this.absolute), base);
  }

  bbt(now) {
    return secondsToBBT(this.advance(now), this.project);
  }
}
