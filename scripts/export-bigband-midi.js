// Writes logic/bigband-template.mid: one named track per big band part.
// Usage: node scripts/export-bigband-midi.js
import { mkdirSync, writeFileSync } from 'node:fs';
import { BIG_BAND_PARTS, TIERS } from '../src/config/bigBand.js';
import { PROJECT } from '../src/config/project.js';
import { renderArrangement } from '../src/score/bigBandScore.js';
import { writeMidiFile } from '../src/score/smf.js';

// One walk through the material, quiet to shout, so every track has notes to audition:
// head whispered, head stated, bridge with answers, head shouted.
const BIG_BAND_EVENTS = renderArrangement([
  { scene: 'A', levels: TIERS[0].levels },
  { scene: 'A', levels: TIERS[1].levels },
  { scene: 'B', levels: TIERS[2].levels },
  { scene: 'A', levels: TIERS[3].levels },
]);

const tracks = BIG_BAND_PARTS.map((part) => ({
  name: part.name,
  channel: part.channel,
  notes: BIG_BAND_EVENTS.filter((event) => event.part === part.id),
}));

const url = new URL('../logic/bigband-template.mid', import.meta.url);
mkdirSync(new URL('.', url), { recursive: true });
writeFileSync(url, writeMidiFile({ bpm: PROJECT.bpm, beatsPerBar: PROJECT.beatsPerBar, tracks }));
console.log(`wrote ${url.pathname}: ${tracks.length} tracks, ${BIG_BAND_EVENTS.length} notes`);
