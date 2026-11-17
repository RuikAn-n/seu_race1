// Turns the tracks exported from Logic Pro into the recorded big band's
// stems: one seamless loop per section and passage, plus a manifest.
// See docs/recorded-band.md.
//
// Usage: node scripts/prepare-band-stems.js --from <folder of exported .wav files> [--out public/audio/band]
//
// Writes FLAC when ffmpeg or afconvert (macOS) is installed, WAV otherwise.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIG_BAND_PARTS, BIG_BAND_SECTIONS } from '../src/config/bigBand.js';
import { PROJECT } from '../src/config/project.js';
import { BARS_PER_CHORUS } from '../src/score/form.js';
import { TAIL_BARS, TAKES, stemName } from '../src/score/recordingTakes.js';
import { cutLoop, matchPartFiles, mixdown, peakOf } from './lib/stems.js';
import { readWav, writeWav } from './lib/wav.js';

const option = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : fallback;
};
const from = option('--from');
const out = option('--out', fileURLToPath(new URL('../public/audio/band/', import.meta.url)));
if (!from) {
  console.error('Usage: node scripts/prepare-band-stems.js --from <folder of exported .wav files>');
  process.exit(1);
}

if (resolve(from) === resolve(out)) {
  console.error('--from and --out must be different folders.');
  process.exit(1);
}

const files = readdirSync(from).filter((file) => /\.wav$/i.test(file));
const { matches, missing } = matchPartFiles(BIG_BAND_PARTS, files);
if (missing.length) {
  console.error(`No exported file found for: ${missing.join(', ')}\nFiles in ${from}: ${files.join(', ') || '(none)'}`);
  process.exit(1);
}

const audio = new Map([...matches].map(([partId, file]) => [partId, readWav(readFileSync(join(from, file)))]));
const rates = new Set([...audio.values()].map(({ sampleRate }) => sampleRate));
if (rates.size !== 1) {
  console.error(`The exported files have different sample rates (${[...rates].join(', ')} Hz); export them again at one rate.`);
  process.exit(1);
}
const [sampleRate] = rates;
const barSeconds = (PROJECT.beatsPerBar * 60) / PROJECT.bpm;
const loopSeconds = BARS_PER_CHORUS * barSeconds;
const loopFrames = Math.round(loopSeconds * sampleRate);
const tailFrames = Math.round(TAIL_BARS * barSeconds * sampleRate);

const stems = BIG_BAND_SECTIONS.flatMap((section) => {
  const parts = BIG_BAND_PARTS.filter(({ sectionId }) => sectionId === section.id);
  const mixed = mixdown(parts.map(({ id }) => audio.get(id)));
  return TAKES.map((take) => ({
    section,
    take,
    channels: cutLoop(mixed, Math.round(take.startBar * barSeconds * sampleRate), loopFrames, tailFrames),
  }));
});

// One gain for every stem keeps the balance Logic had, while nothing clips.
const peak = Math.max(...stems.map(({ channels }) => peakOf(channels)));
const gain = peak > 0.95 ? 0.95 / peak : 1;
stems.forEach(({ channels }) => channels.forEach((channel) => channel.forEach((value, i) => { channel[i] = value * gain; })));

const has = (command, args) => spawnSync(command, args, { stdio: 'ignore' }).status === 0;
const encoder = has('ffmpeg', ['-version']) ? 'ffmpeg' : process.platform === 'darwin' && has('which', ['afconvert']) ? 'afconvert' : null;
if (!encoder) console.warn('Neither ffmpeg nor afconvert found: writing WAV, which is about twice the size of FLAC.');

mkdirSync(out, { recursive: true });
// Replace stems from an earlier run; nothing else in the folder is touched.
readdirSync(out).filter((file) => /\.(wav|flac)$|^manifest\.json$/i.test(file)).forEach((file) => rmSync(join(out, file)));
const manifest = {
  bpm: PROJECT.bpm,
  beatsPerBar: PROJECT.beatsPerBar,
  bars: BARS_PER_CHORUS,
  loopSeconds,
  sampleRate,
  gain,
  parts: Object.fromEntries(matches),
  stems: {},
};

stems.forEach(({ section, take, channels }) => {
  const name = stemName(section.id, take);
  const wav = join(out, `${name}.wav`);
  writeFileSync(wav, writeWav({ sampleRate, channels }));
  let file = `${name}.wav`;
  if (encoder) {
    const flac = join(out, `${name}.flac`);
    const args = encoder === 'ffmpeg'
      ? ['-y', '-loglevel', 'error', '-i', wav, '-c:a', 'flac', flac]
      : ['-f', 'flac', '-d', 'flac', wav, flac];
    const result = spawnSync(encoder, args, { stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`${encoder} failed on ${name}`);
    rmSync(wav);
    file = `${name}.flac`;
  }
  manifest.stems[section.id] ??= {};
  manifest.stems[section.id][take.variant] = file;
});

writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${stems.length} stems (${loopSeconds.toFixed(3)} s loops at ${sampleRate} Hz, gain ${gain.toFixed(3)}) in ${out}`);
