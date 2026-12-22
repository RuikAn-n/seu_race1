// Usage: npm run export:midi
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SWING_BPM } from '../src/config/bigBand.js';
import { PROJECT } from '../src/config/project.js';
import { auditionNotes } from '../src/score/bigBandScore.js';
import { logicTracks } from '../src/score/logicScore.js';
import { writeMidiFile } from '../src/score/smf.js';

const [mode, output] = process.argv.slice(2);
if (mode && (!['--mix', '--faders'].includes(mode) || !output)) {
  throw new Error('Usage: npm run export:midi [-- --mix|--faders destination.mid]');
}
const tracks = logicTracks(auditionNotes(), { mix: mode === '--mix', fadersOnly: mode === '--faders' });

const url = mode ? pathToFileURL(resolve(output)) : new URL('../logic/bigband-template.mid', import.meta.url);
const bytes = writeMidiFile({ bpm: SWING_BPM, beatsPerBar: PROJECT.beatsPerBar, tracks });
mkdirSync(new URL('.', url), { recursive: true });
if (!existsSync(url) || !readFileSync(url).equals(bytes)) writeFileSync(url, bytes, { flag: mode ? 'wx' : 'w' });
const count = (field) => tracks.reduce((sum, track) => sum + track[field].length, 0);
console.log(`After Hours • ${SWING_BPM} BPM • ${tracks.length} tracks • ${count('notes')} notes & switches • ${count('controls')} controls`);
