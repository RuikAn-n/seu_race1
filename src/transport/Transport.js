import { wrapTime } from '../lib/math.js';
import { secondsToBBT } from './musicalTime.js';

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
    const travelled = (now - this.clock) * this.tempo;
    this.absolute += travelled;
    this.position = wrapTime(this.position + travelled, this.duration);
    this.clock = now;
    return this.position;
  }

  setTempo(tempo, now) {
    if (this.running) this.advance(now);
    this.tempo = tempo;
  }

  /**
   * Start at `when` (>= now): at that instant the audio plays the current
   * position exactly, so a start from 0 keeps the downbeat. The transport is
   * anchored to that same (position, when) pair, so later joins computed from
   * `advance()` line up with the audio. Returns the start position.
   */
  start(now, when) {
    this.absolute = this.position;
    this.clock = when;
    this.running = true;
    return this.position;
  }

  stop(now, reset = false) {
    const position = reset ? 0 : this.advance(now);
    this.running = false;
    this.position = position;
    this.clock = 0;
    return position;
  }

  /** Score position at a future context time, assuming tempo stays constant. */
  positionAt(when, now, from = this.advance(now)) {
    return wrapTime(from + Math.max(0, when - now) * this.tempo, this.duration);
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
    return now + delta / this.tempo;
  }

  /** Context time at which the unwrapped position reaches `targetAbsolute`. */
  timeOfAbsolute(targetAbsolute, now) {
    this.advance(now);
    const base = Math.max(now, this.clock);
    return base + Math.max(0, targetAbsolute - this.absolute) / this.tempo;
  }

  bbt(now) {
    return secondsToBBT(this.advance(now), this.project);
  }
}
