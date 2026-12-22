import { nextBoundary } from '../transport/musicalTime.js';

/**
 * Look-ahead scheduler for quantized intents ("A Tale of Two Clocks").
 *
 * A coarse JS timer wakes up every `intervalMs`; any intent whose musical
 * target falls inside the next `lookAhead` seconds is handed to `dispatch`
 * together with its exact audio-context time, and the renderer schedules it
 * sample-accurately. Timer jitter therefore never reaches the audio.
 *
 * Targets are stored as unwrapped transport positions, so a boundary across
 * the loop wrap and tempo changes while waiting are both handled.
 *
 * Intent: { actions: object[], quantize: 'now' | 'swing' | 'beat' | 'bar' | 'phrase', ruleId? }
 * enqueue() returns the unwrapped transport position the intent is due at
 * (null when it ran at once), for callers that want to prepare its arrival.
 * dispatch(intent, when) is called exactly once per intent.
 */
export class Scheduler {
  constructor({
    transport,
    project,
    now,
    dispatch,
    priority = () => 0,
    lookAhead = 0.1,
    intervalMs = 25,
    // Wrapped: the browser's timer functions throw when called as methods of another object.
    timers = { set: (callback, ms) => setInterval(callback, ms), clear: (id) => clearInterval(id) },
  }) {
    this.transport = transport;
    this.project = project;
    this.now = now;
    this.dispatch = dispatch;
    this.priority = priority;
    this.lookAhead = lookAhead;
    this.intervalMs = intervalMs;
    this.timers = timers;
    this.queue = [];
    this.timer = null;
  }

  enqueue(intent) {
    const now = this.now();
    const unit = intent.quantize ?? 'now';

    if (unit === 'now' || !this.transport.running) {
      this.dispatch(intent, now);
      return null;
    }

    const position = this.transport.advance(now);
    const boundary = nextBoundary(position, unit, this.project);
    const targetAbsolute = this.transport.absolute + (boundary - position);
    this.queue.push({ intent, targetAbsolute });
    this.ensureTimer();
    this.tick();
    return targetAbsolute;
  }

  /**
   * Run `intent` when the transport reaches the unwrapped position
   * `targetAbsolute` (score seconds), for targets the musical grid does not
   * name, such as the top of a chorus.
   */
  enqueueAt(intent, targetAbsolute) {
    if (!this.transport.running) {
      this.dispatch(intent, this.now());
      return null;
    }
    this.queue.push({ intent, targetAbsolute });
    this.ensureTimer();
    this.tick();
    return targetAbsolute;
  }

  /** Forget the intents of `ruleId` that have not run yet. */
  cancel(ruleId) {
    this.cancelWhere((intent) => intent.ruleId === ruleId);
  }

  /** The newest cue for a player supersedes a command still waiting on the grid. */
  cancelWhere(matches) {
    this.queue = this.queue.filter(({ intent }) => !matches(intent));
    if (!this.queue.length) this.stopTimer();
  }

  tick() {
    const now = this.now();
    if (!this.transport.running) {
      this.flush(now);
      return;
    }

    const due = [];
    this.queue = this.queue.filter((entry) => {
      const when = this.transport.timeOfAbsolute(entry.targetAbsolute, now);
      if (when - now <= this.lookAhead) {
        due.push({ entry, when });
        return false;
      }
      return true;
    });
    // A wrapped phrase boundary and an absolute beat can differ by a
    // floating point rounding error even when they name the same instant.
    due.sort((a, b) => Math.round(a.when * 1e6) - Math.round(b.when * 1e6)
      || this.priority(b.entry.intent) - this.priority(a.entry.intent));
    for (const { entry, when } of due) this.dispatch(entry.intent, when);
    if (!this.queue.length) this.stopTimer();
  }

  /** Transport stopped: run anything pending immediately, unquantized. */
  flush(now = this.now()) {
    const pending = this.queue;
    this.queue = [];
    this.stopTimer();
    pending.forEach(({ intent }) => this.dispatch(intent, now));
  }

  pendingCount() {
    return this.queue.length;
  }

  pendingIntents() {
    return this.queue.map((entry) => entry.intent);
  }

  ensureTimer() {
    if (this.timer == null) this.timer = this.timers.set(() => this.tick(), this.intervalMs);
  }

  stopTimer() {
    if (this.timer != null) this.timers.clear(this.timer);
    this.timer = null;
  }

  dispose() {
    this.queue = [];
    this.stopTimer();
  }
}
