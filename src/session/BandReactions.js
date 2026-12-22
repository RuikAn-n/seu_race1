import { BIG_BAND_SECTIONS, DRUM_CHANNEL } from '../config/bigBand.js';
import { PROJECT } from '../config/project.js';
import { BUTTON_BREATH, closingHit, DRUM, SWING, variantOf } from '../score/bigBandScore.js';
import { performanceControls } from '../score/dynamics.js';
import { isCadenzaScene } from '../score/form.js';
import { afterFigure, cueFigure, soloReply } from '../score/responses.js';
import { nextBoundary, secondsPerBeat } from '../transport/musicalTime.js';

const SPB = secondsPerBeat(PROJECT.bpm);
const grid = { ...PROJECT, swing: SWING };
export const HORNS = ['saxes', 'trumpets', 'trombones'];
const ANSWERS = { saxes: ['trumpets', 'trombones'], trumpets: ['saxes', 'trombones'], trombones: ['saxes', 'trumpets'] };

export function guestLevels({ level, focus }) {
  return Object.fromEntries(HORNS.map((id) =>
    [id, level && focus && focus !== id ? Math.max(1, level - 1) : level]));
}

/** Quantize from the first moment that has not already gone to the MIDI port. */
export function cuePosition(renderer, unit = 'swing') {
  return nextBoundary(renderer.absoluteAt(renderer.now + renderer.lookAhead + 0.018), unit, grid);
}

export class BandReactions {
  constructor(session) {
    this.session = session;
    this.reset();
  }

  get midi() { return this.session.engines.midi; }

  reset() {
    this.queue = [];
    this.lights = {};
    this.exchange = null;
    this.lastAccent = -Infinity;
    this.lastWind = null;
    this.lastPulseSize = null;
    this.endingFrom = Infinity;
  }

  /** Both fists at the turnaround: breathe, then resolve the last A7
   * together on beat four. Elsewhere, just finish the current bar. */
  close(at) {
    const { midi } = this;
    midi.cutoffAt = at;
    const beat = at / SPB - 1;
    const from = (beat - BUTTON_BREATH) * SPB;
    if (Math.abs(at - Math.round(at / midi.loopSeconds) * midi.loopSeconds) > 1e-6 || from <= midi.cursor) return;
    this.endingFrom = from;
    midi.cancelFigures(() => true, from);
    const notes = closingHit(beat);
    // The renderer still honours rests, the guest's current levels, and
    // the band's key, leaving the drum and articulation keys unshifted.
    const events = [...performanceControls(notes), ...notes].map((event) => ({
      ...event, at: event.start * SPB, kind: 'ending', source: 'ensemble',
      ...(event.duration ? { duration: event.duration * SPB } : {}),
    }));
    for (const { id: sectionId } of BIG_BAND_SECTIONS) {
      midi.scheduleOneShots(events.filter((n) => n.sectionId === sectionId),
        { sectionId, from, until: at, release: true, kind: 'ending', source: 'ensemble' });
    }
  }

  /** The renderer tells us about actual sounding attacks, excluding keyswitches
   * and CCs. Hold future attacks until the same clock reaches their note-on. */
  attack(event) {
    // Animation frames can be suspended while Logic is in front.
    if (this.queue.length >= 128) this.queue.splice(0, 64);
    this.queue.push(event);
  }

  update(now) {
    let changed = false;
    const lights = { ...this.lights };
    this.queue.sort((a, b) => a.at - b.at);
    while (this.queue.length && this.queue[0].at <= now) {
      const hit = this.queue.shift();
      if (now - hit.at > 0.4) continue;
      const { sectionId: id, kind, at } = hit;
      if (lights[id] && at - lights[id].at < 0.025) continue;
      let light = hit;
      const foreground = this.exchange && ['call', 'answer', 'accent', 'fill'].includes(this.exchange.kind)
        && at - this.exchange.at < 0.55;
      if (kind !== 'score' && !(kind === 'solo' && foreground)) {
        this.exchange = hit;
      } else if (HORNS.includes(id)) {
        const prior = this.lastWind;
        const follows = prior && prior.sectionId !== id && at - prior.at < 1.45;
        if (!foreground && kind === 'score') {
          const respondsTo = follows ? prior.sectionId : prior?.sectionId === id && at - prior.at < 0.5
            ? prior.respondsTo : null;
          light = { ...hit, kind: respondsTo ? 'reply' : 'lead', respondsTo };
          this.exchange = light;
          this.lastWind = light;
        }
      }
      lights[id] = light;
      changed = true;
    }
    for (const [id, hit] of Object.entries(lights)) {
      if (now - hit.at > (id === 'drums' ? 0.135 : 0.24)) {
        delete lights[id];
        changed = true;
      }
    }
    if (this.exchange && now - this.exchange.at > 1.05) {
      this.exchange = null;
      changed = true;
    }
    if (changed) {
      this.lights = lights;
      this.session.store.setState({ sounding: lights, exchange: this.exchange });
    }
  }

  /** A new gesture interrupts pending replies. It never writes on the solo
   * channel or on the other conductor's side of the stage. */
  cue(sectionId, when, source = 'conductor') {
    const { transport, band, state, cadenzas } = this.session;
    const { midi } = this;
    if (!transport.running || !this.session.isBand || cadenzas.lockedSection === sectionId) return;
    const at = midi.absoluteAt(when);
    if (at >= this.endingFrom) return;
    const levels = state.levels;
    if (source === 'guest' && !band.guest) return;
    if (source !== 'guest' && band.guest && HORNS.includes(sectionId)) return;
    const horn = HORNS.includes(sectionId);
    // The scheduler can have dispatched the band's return before the final
    // animation frame of the solo. Use the scene at the cue's musical target.
    const underSolo = isCadenzaScene(band.scene);
    const origin = underSolo ? midi.soloStart : 0;
    midi.cancelFigures((item) => item.kind !== 'ending'
      && (item.sectionId === sectionId || (horn && item.source === source && item.kind === 'answer')), at - 0.002);
    if (!levels[sectionId] || at <= midi.cursor) return;
    const play = (id, beat, count, kind) => {
      if (origin + beat * SPB >= this.endingFrom) return [];
      const figure = underSolo ? soloReply : cueFigure;
      const notes = figure({ scene: band.scene, sectionId: id, level: count, beat, kind, source });
      if (!notes.length) return [];
      const variant = variantOf(band.scene, levels[id]);
      const shots = notes.map(({ start, duration, ...note }) => ({
        ...note, at: origin + start * SPB, duration: duration * SPB, variant,
        respondsTo: note.respondsTo ?? (kind === 'answer' ? sectionId : null),
      }));
      const first = shots[0].at;
      const until = Math.min(this.endingFrom, Math.max(...shots.map((note) => note.at + note.duration)));
      // Keep the entire breath and expression arc in score time so a
      // tempo change or cancelled answer also moves or cancels its tail.
      const controls = performanceControls(notes).map(({ start, ...cc }) => ({
        ...cc, at: origin + start * SPB, variant, source, kind: notes[0].kind, respondsTo: shots[0].respondsTo,
      }));
      midi.scheduleOneShots([...controls, ...shots].filter((event) => event.at < this.endingFrom), {
        sectionId: id, from: first - 0.008, attackAt: first, until, source, kind: notes[0].kind, variant,
        respondsTo: shots[0].respondsTo,
        release: id !== 'drums', keep: (note) => id === 'drums' && (note === DRUM.kick || note === DRUM.hatFoot),
      });
      return notes;
    };
    const call = play(sectionId, (at - origin) / SPB, levels[sectionId], 'call');
    if (!horn || !call.length || underSolo) return;
    const answer = ANSWERS[sectionId].find((id) => levels[id] && (source === 'guest' || band.pins[id] == null));
    if (answer) play(answer, afterFigure(call), Math.min(2, levels[answer]), 'answer');
  }

  /** A pronounced downstroke gets a drum catch. Ordinary repeated pulses
   * continue to steer tempo without stacking a second beat on the ride. */
  pulse({ beatSize, beatInBar }, now) {
    if (beatSize == null) return;
    const previous = this.lastPulseSize;
    this.lastPulseSize = beatSize;
    const { state, cadenzas, band } = this.session;
    if (cadenzas.active || !state.levels.drums || now - this.lastAccent < 0.82 || beatSize < 0.66) return;
    if (beatInBar !== 1 && (previous == null || beatSize - previous < 0.16)) return;
    const at = cuePosition(this.midi);
    if (this.midi.replacements.some((r) => r.sectionId === 'drums' && r.from <= at && r.until >= at)) return;
    this.lastAccent = now;
    const note = beatInBar === 1 && beatSize > 0.86 ? DRUM.crash : DRUM.snare;
    const variant = variantOf(band.scene, state.levels.drums);
    this.midi.scheduleOneShots([{
      sectionId: 'drums', channel: DRUM_CHANNEL, at, duration: 0.18 * SPB, note,
      velocity: Math.round(68 + beatSize * 35), kind: 'accent', source: 'baton', variant,
    }], {
      sectionId: 'drums', from: at - 0.015, until: at + 0.015, kind: 'accent', source: 'baton', variant,
      keep: (pitch) => pitch === DRUM.hatFoot || pitch === DRUM.kick,
    });
  }
}
