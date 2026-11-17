// Downloads the FluidR3_GM instruments the built-in sampler plays into
// public/soundfonts/FluidR3_GM, keeping only the notes the band can reach
// (each part's range in src/config/bigBand.js, plus a small margin).
//
// Usage:
//   node scripts/fetch-soundfonts.js
//   node scripts/fetch-soundfonts.js --from <folder with untrimmed *-mp3.js files>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SOUNDFONT_SOURCE, patchRanges } from '../src/config/sampler.js';

const NOTE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** MIDI.js note names ("Bb3", "C4") to MIDI note numbers (C4 = 60). */
const midiOf = (name) => {
  const match = /^([A-G])(b?)(-?\d)$/.exec(name);
  if (!match) throw new Error(`not a note name: ${name}`);
  return 12 * (Number(match[3]) + 1) + NOTE[match[1]] - (match[2] ? 1 : 0);
};

const fromIndex = process.argv.indexOf('--from');
const from = fromIndex > 0 ? process.argv[fromIndex + 1] : null;
const outDir = new URL('../public/soundfonts/FluidR3_GM/', import.meta.url);
mkdirSync(outDir, { recursive: true });

const download = async (url) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      return await response.text();
    } catch (error) {
      if (attempt >= 5) throw error;
      console.warn(`retrying ${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
};

for (const [patch, [low, high]] of Object.entries(patchRanges())) {
  const file = `${patch}-mp3.js`;
  const source = from ? readFileSync(join(from, file), 'utf8') : await download(`${SOUNDFONT_SOURCE}/${file}`);
  const entries = [...source.matchAll(/"([A-G]b?-?\d)":\s*"(data:audio\/[^"]+)"/g)];
  if (!entries.length) throw new Error(`${file}: no samples found`);
  const kept = entries.filter(([, name]) => midiOf(name) >= low && midiOf(name) <= high);
  // Same layout as the original files: smplr reads the object up to its last comma.
  const text = [
    "if (typeof(MIDI) === 'undefined') var MIDI = {};",
    "if (typeof(MIDI.Soundfont) === 'undefined') MIDI.Soundfont = {};",
    `MIDI.Soundfont.${patch} = {`,
    ...kept.map(([, name, data]) => `"${name}": "${data}",`),
    '}',
    '',
  ].join('\n');
  writeFileSync(new URL(file, outDir), text);
  console.log(`${file}: kept ${kept.length} of ${entries.length} notes (${low}-${high}), ${(text.length / 1e6).toFixed(2)} MB`);
}
