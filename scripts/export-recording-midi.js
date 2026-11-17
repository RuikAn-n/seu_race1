// Writes logic/recorded-band-takes.mid: every passage of every section, end
// to end, to be played by the Logic template and exported as audio.
// See docs/recorded-band.md. Usage: node scripts/export-recording-midi.js
import { mkdirSync, writeFileSync } from 'node:fs';
import { PROJECT } from '../src/config/project.js';
import { TAKES, TOTAL_BARS, recordingTracks } from '../src/score/recordingTakes.js';
import { writeMidiFile } from '../src/score/smf.js';

const tracks = recordingTracks();
const url = new URL('../logic/recorded-band-takes.mid', import.meta.url);
mkdirSync(new URL('.', url), { recursive: true });
writeFileSync(url, writeMidiFile({ bpm: PROJECT.bpm, beatsPerBar: PROJECT.beatsPerBar, tracks }));
console.log(`wrote ${url.pathname}: ${tracks.length} tracks, ${TAKES.length} takes, ${TOTAL_BARS} bars`);
TAKES.forEach(({ name, startBar }) => console.log(`  take ${name}: bars ${startBar + 1}-${startBar + 8} (+1 bar of tail)`));
