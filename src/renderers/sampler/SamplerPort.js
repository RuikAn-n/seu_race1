import { BIG_BAND_PARTS } from '../../config/bigBand.js';
import { DRUM_MIX, PATCH_BY_PART, PATCH_MIX, ROOM_SEND, SAMPLER_DRUM_CHANNEL, SOUNDFONT_PATH } from '../../config/sampler.js';
import { createDrumKit } from './drumKit.js';
import { createMidiRouter } from './midiRouter.js';

export const SAMPLER_PORT_ID = 'browser-sampler';
export const SAMPLER_PORT_NAME = '浏览器内置音源（无需 Logic）';

const loadSoundfont = async (context, patch, options) => {
  const { Soundfont } = await import('smplr');
  const instrument = new Soundfont(context, { instrumentUrl: `${SOUNDFONT_PATH}/${patch}-mp3.js`, ...options });
  await instrument.ready;
  return instrument;
};

/** A short, dark room: decaying stereo noise. */
const roomImpulse = (context, seconds = 1.6) => {
  const length = Math.round(context.sampleRate * seconds);
  const impulse = context.createBuffer(2, length, context.sampleRate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  }
  return impulse;
};

/**
 * The big band in the browser, as a MIDI output port. MidiRenderer sends it
 * exactly what it sends Logic through the IAC bus (note on/off, CC11, all
 * notes off, with Web MIDI timestamps), so the score, the scheduler and every
 * gesture work unchanged. Samples load on first use: call prepare() from a
 * click, which also lets the browser start audio.
 */
export class SamplerPort {
  constructor({
    parts = BIG_BAND_PARTS,
    createContext = () => new AudioContext({ latencyHint: 'interactive' }),
    loadInstrument = loadSoundfont,
    createDrums = createDrumKit,
    clock = () => performance.now(),
  } = {}) {
    this.id = SAMPLER_PORT_ID;
    this.name = SAMPLER_PORT_NAME;
    this.state = 'connected';
    this.parts = parts;
    this.createContext = createContext;
    this.loadInstrument = loadInstrument;
    this.createDrums = createDrums;
    this.clock = clock;

    this.context = null;
    this.router = null;
    this.loading = null;
    this.loaded = false;
    this.dropped = 0;
  }

  /** Load the samples (once) and make sure audio is running. */
  async prepare() {
    this.loading ??= this.load().catch((error) => {
      this.loading = null;
      throw error;
    });
    await this.loading;
    if (this.context.state === 'suspended') await this.context.resume();
  }

  async load() {
    const context = this.createContext();
    this.context = context;

    // band -> expression (CC11) -> compressor -> out, with a send to the room.
    const band = context.createGain();
    const expression = context.createGain();
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.ratio.value = 3;
    const room = context.createConvolver();
    room.buffer = roomImpulse(context);
    const send = context.createGain();
    send.gain.value = ROOM_SEND;
    band.connect(expression);
    expression.connect(compressor);
    expression.connect(send);
    send.connect(room);
    room.connect(compressor);
    compressor.connect(context.destination);

    const drumBus = context.createGain();
    drumBus.gain.value = DRUM_MIX.gain;
    const drumPan = context.createStereoPanner();
    drumPan.pan.value = DRUM_MIX.pan;
    drumBus.connect(drumPan);
    drumPan.connect(band);
    const drums = this.createDrums(context, drumBus);

    const patches = [...new Set(this.parts.map(({ id }) => PATCH_BY_PART[id]).filter(Boolean))];
    const instruments = new Map(await Promise.all(patches.map(async (patch) => [
      patch,
      await this.loadInstrument(context, patch, { destination: band, ...PATCH_MIX[patch] }),
    ])));

    const channels = new Map();
    this.parts.forEach(({ id, channel, range }) => {
      const patch = PATCH_BY_PART[id];
      if (patch) channels.set(channel, { instrument: instruments.get(patch), range });
    });

    this.router = createMidiRouter({
      channels,
      drumChannel: SAMPLER_DRUM_CHANNEL,
      drums,
      onExpression: (value, time) => {
        expression.gain.setTargetAtTime((value / 127) ** 2, Math.max(time, context.currentTime), 0.03);
      },
    });
    this.loaded = true;
  }

  /**
   * Context time at which a Web MIDI timestamp (performance.now() ms) is
   * heard: anchored on what the speakers play now, so the band sounds when
   * the IAC bus would have delivered the note.
   */
  toContextTime(timestamp) {
    const { context } = this;
    const stamp = context.getOutputTimestamp?.();
    const time = stamp?.performanceTime > 0
      ? stamp.contextTime + (timestamp - stamp.performanceTime) / 1000
      : context.currentTime + (timestamp - this.clock()) / 1000;
    return Math.max(time, context.currentTime);
  }

  /** MIDIOutput.send: one message, with an optional timestamp in performance.now() ms. */
  send(bytes, timestamp = this.clock()) {
    if (!this.router) {
      this.dropped += 1;
      return;
    }
    this.router.handle(bytes, this.toContextTime(timestamp));
  }

  debugSnapshot() {
    return {
      loaded: this.loaded,
      contextState: this.context?.state ?? null,
      dropped: this.dropped,
      ...(this.router?.stats() ?? { played: 0, skipped: 0, sounding: 0 }),
    };
  }

  /** Release audio; prepare() loads again if the port is used later. */
  async dispose() {
    const { context } = this;
    this.router = null;
    this.loading = null;
    this.loaded = false;
    this.context = null;
    if (context && context.state !== 'closed') await context.close();
  }
}
