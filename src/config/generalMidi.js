import { BIG_BAND_PARTS, DRUM_CHANNEL } from './bigBand.js';

/**
 * General MIDI mode: the big band through a GM sound module instead of
 * Logic Pro. On Windows that is CoolSoft VirtualMIDISynth with an SF2
 * soundfont (docs/windows-gm.md), or at a pinch the built-in Microsoft GS
 * Wavetable Synth. Logic takes its sounds from the template; a GM module has
 * to be told which instrument plays on each channel, and has no use for the
 * Studio Horns keyswitches, which it would sound as stray low notes.
 */

/** GM program (0-based) of each part. */
export const GM_PROGRAM_BY_PART = {
  alto1: 65, // Alto Sax
  alto2: 65,
  tenor1: 66, // Tenor Sax
  tenor2: 66,
  bari: 67, // Baritone Sax
  trumpet1: 56, // Trumpet
  trumpet2: 56,
  trumpet3: 56,
  trumpet4: 56,
  trombone1: 57, // Trombone; GM has no bass trombone
  trombone2: 57,
  trombone3: 57,
  bassTrombone: 57,
  piano: 0, // Acoustic Grand Piano
  bass: 32, // Acoustic Bass
};

/**
 * Drum kit on channel 10. 0 is the standard kit every GM soundfont has; GS
 * style soundfonts add 32 (Jazz) and 40 (Brush). If the drums fall silent
 * after changing this, the soundfont lacks that kit: go back to 0.
 */
export const GM_DRUM_KIT = 0;

/** Seat of each section (CC10: 0 left, 64 centre, 127 right), roughly as on stage. */
export const GM_PAN_BY_SECTION = { saxes: 74, trumpets: 86, trombones: 80, piano: 40, bass: 54, drums: 50 };
export const GM_CHANNEL_VOLUME = 100;
export const GM_REVERB = 40;

/** Ports that are GM sound modules rather than a DAW; GM mode switches on by itself for them. */
export const GM_PORT_PATTERN = /virtualmidisynth|gs wavetable|fluidsynth|bassmidi|timidity|sound canvas|sc-va/i;
export const isGeneralMidiPort = (name = '') => GM_PORT_PATTERN.test(name);

/**
 * Output latency compensation (milliseconds): a soft synth sounds a note
 * some time after receiving it, so the band is sent that much earlier.
 */
export const DEFAULT_OUTPUT_LATENCY_MS = 0;
export const MAX_OUTPUT_LATENCY_MS = 500;

const CONTROL_CHANGE = 0xb0;
const PROGRAM_CHANGE = 0xc0;

/** Messages that set a GM module up for the band: per channel, controllers reset, bank 0, program, volume, seat, reverb. */
export const generalMidiSetup = (parts = BIG_BAND_PARTS) => {
  const channels = new Map();
  parts.forEach(({ id, channel, sectionId }) => {
    if (channels.has(channel)) return;
    channels.set(channel, { program: channel === DRUM_CHANNEL ? GM_DRUM_KIT : GM_PROGRAM_BY_PART[id], sectionId });
  });
  return [...channels].sort(([a], [b]) => a - b).flatMap(([channel, { program, sectionId }]) => {
    const cc = CONTROL_CHANGE | (channel - 1);
    return [
      [cc, 121, 0], // reset all controllers
      [cc, 0, 0], // bank select
      [cc, 32, 0],
      [PROGRAM_CHANGE | (channel - 1), program],
      [cc, 7, GM_CHANNEL_VOLUME],
      [cc, 10, GM_PAN_BY_SECTION[sectionId] ?? 64],
      [cc, 91, GM_REVERB],
      [cc, 93, 0], // no chorus
    ];
  });
};
