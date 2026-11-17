import { BIG_BAND_PARTS, DRUM_CHANNEL } from './bigBand.js';

/**
 * The big band's built-in sound: sampled horns, piano and bass, synthesised
 * drums, all in the browser. It is offered as one more output port next to
 * the real MIDI ports (renderers/sampler/SamplerPort.js), so a computer
 * without Logic Pro, or a browser without Web MIDI, still hears the band.
 *
 * Samples are the FluidR3_GM soundfont (Frank Wen, CC BY 3.0) as rendered
 * by Benjamin Gleitzman's midi-js-soundfonts, kept in public/soundfonts and
 * trimmed to the notes the band plays (scripts/fetch-soundfonts.js).
 */
export const SOUNDFONT_KIT = 'FluidR3_GM';
export const SOUNDFONT_SOURCE = 'https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM';
export const SOUNDFONT_PATH = '/soundfonts/FluidR3_GM';

/** Which soundfont instrument plays each part. The drums are synthesised instead. */
export const PATCH_BY_PART = {
  alto1: 'alto_sax',
  alto2: 'alto_sax',
  tenor1: 'tenor_sax',
  tenor2: 'tenor_sax',
  bari: 'baritone_sax',
  trumpet1: 'trumpet',
  trumpet2: 'trumpet',
  trumpet3: 'trumpet',
  trumpet4: 'trumpet',
  trombone1: 'trombone',
  trombone2: 'trombone',
  trombone3: 'trombone',
  bassTrombone: 'trombone',
  piano: 'acoustic_grand_piano',
  bass: 'acoustic_bass',
};

/**
 * Starting balance and seating, to be tuned by ear. `volume` is on smplr's
 * 0–127 scale; `pan` from -1 (left) to 1 (right), roughly as the band sits
 * on stage (config/stage.js): rhythm section on the left, horns on the right.
 */
export const PATCH_MIX = {
  alto_sax: { volume: 80, pan: 0.15 },
  tenor_sax: { volume: 80, pan: 0.2 },
  baritone_sax: { volume: 84, pan: 0.1 },
  trumpet: { volume: 72, pan: 0.35 },
  trombone: { volume: 80, pan: 0.25 },
  acoustic_grand_piano: { volume: 96, pan: -0.35 },
  acoustic_bass: { volume: 118, pan: -0.1 },
};

/** Synthesised drum kit level (0..1) and seat. */
export const DRUM_MIX = { gain: 0.7, pan: -0.2 };

/** Share of the band sent to the room reverb (0..1). */
export const ROOM_SEND = 0.16;

/** Semitones kept beyond each part's range, so nothing written is ever out of reach. */
export const SAMPLE_MARGIN = 2;

export const SAMPLER_DRUM_CHANNEL = DRUM_CHANNEL;

/** MIDI note range [low, high] each soundfont instrument must cover: its parts' ranges plus a margin. */
export const patchRanges = (parts = BIG_BAND_PARTS) => {
  const ranges = {};
  parts.forEach(({ id, range }) => {
    const patch = PATCH_BY_PART[id];
    if (!patch) return;
    const [low, high] = ranges[patch] ?? [Infinity, -Infinity];
    ranges[patch] = [Math.min(low, range[0] - SAMPLE_MARGIN), Math.max(high, range[1] + SAMPLE_MARGIN)];
  });
  return ranges;
};
