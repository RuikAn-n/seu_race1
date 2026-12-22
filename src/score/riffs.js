import { n } from './harmony.js';

// After Hours. One-based bar number, minimum level, then notes within the bar.
// Offsets are straight eighths here. The same swing grid drives the rhythm
// section and any punctuations the conductor adds in performance.
function phrase(bar, level, ...notes) {
  return notes.map(([offset, pitch, length = 0.5, articulation], i) => ({
    beat: (bar - 1) * 4 + offset, pitch: n(pitch), length, articulation, level,
    entry: i === 0, end: i === notes.length - 1,
  }));
}

// A: the rising three-note cell returns on Em. Low brass answers the first
// question, high brass answers the second. The last half-bar is for the kit.
const head = {
  saxes: [
    ...phrase(1, 1, [0, 'F#4'], [0.5, 'A4'], [1, 'B4'], [1.5, 'A4', 0.78]),
    ...phrase(1, 3, [3.5, 'F#4']),
    ...phrase(2, 2, [0, 'G4'], [0.5, 'B4'], [1, 'D5', 0.65]),
    ...phrase(3, 1, [0, 'G4'], [0.5, 'B4'], [1, 'D5'], [1.5, 'B4', 0.78]),
    ...phrase(3, 3, [3.5, 'G4']),
    ...phrase(4, 1, [0, 'Bb4'], [0.5, 'A4'], [1, 'G4', 0.55]),
    ...phrase(5, 1, [0.5, 'A4'], [1, 'C#5'], [1.5, 'E5'], [2, 'D#5', 0.7]),
    ...phrase(6, 2, [1, 'D5'], [1.5, 'B4'], [2, 'G4', 0.52]),
    ...phrase(6, 3, [3.5, 'C#5']),
    ...phrase(7, 1, [0, 'D5', 0.75], [1, 'A4'], [1.5, 'F#4']),
    ...phrase(7, 3, [3, 'F#4'], [3.5, 'A4']),
    ...phrase(8, 2, [0, 'Bb4'], [0.5, 'D5'], [1, 'F5', 0.58]),
    ...phrase(8, 3, [2, 'C#5', 0.62, 'short']),
  ],
  trombones: [
    ...phrase(1, 1, [2.5, 'F#4', 0.44], [3, 'E4', 0.39, 'staccato']),
    ...phrase(2, 3, [1.5, 'E4', 0.4]),
    ...phrase(2, 1, [3.5, 'D#4', 0.38]),
    ...phrase(3, 2, [3, 'D4', 0.38]),
    ...phrase(4, 1, [1.5, 'D4'], [2, 'E4', 0.42]),
    ...phrase(5, 2, [0, 'E4', 0.36]),
    ...phrase(5, 1, [3, 'D#4'], [3.5, 'C#4']),
    ...phrase(6, 1, [0, 'B3', 0.62]),
    ...phrase(6, 3, [2.5, 'C#4'], [3, 'G3', 0.35]),
    ...phrase(7, 2, [2, 'D4'], [2.5, 'F#4', 0.42]),
    ...phrase(8, 1, [1.5, 'D4'], [2, 'C#4', 0.54, 'short']),
  ],
  trumpets: [
    ...phrase(1, 3, [3, 'A5', 0.31, 'staccato']),
    ...phrase(2, 2, [2, 'F#5']),
    ...phrase(2, 1, [2.5, 'D#5'], [3, 'C#5', 0.45]),
    ...phrase(3, 1, [2.5, 'G5', 0.43, 'staccato']),
    ...phrase(3, 3, [3, 'B5', 0.42]),
    ...phrase(4, 2, [2.5, 'E5'], [3, 'G5', 0.6]),
    ...phrase(5, 3, [2, 'D#5', 0.53], [2.5, 'F#5']),
    ...phrase(6, 2, [0.5, 'B4', 0.46]),
    ...phrase(6, 1, [2.5, 'C#5'], [3, 'G5', 0.44]),
    ...phrase(7, 3, [0, 'F#5', 0.73, 'fall']),
    ...phrase(7, 2, [2.5, 'D5', 0.41]),
    ...phrase(7, 1, [3, 'F#5', 0.46]),
    ...phrase(8, 3, [0, 'F5', 0.4], [0.5, 'A5', 0.41]),
    ...phrase(8, 1, [2, 'G5', 0.59, 'short']),
  ],
};

// B: the bones start the bridge. Trumpets carry the second half of each
// question and the reeds answer downwards, leaving the lift back to D open.
const bridge = {
  trombones: [
    ...phrase(1, 1, [0, 'D4'], [0.5, 'F4'], [1, 'A4', 0.57]),
    ...phrase(2, 2, [2.5, 'B3'], [3, 'D4', 0.45]),
    ...phrase(3, 1, [0, 'C4'], [0.5, 'E4'], [1, 'G4', 0.57]),
    ...phrase(3, 3, [3.5, 'E4']),
    ...phrase(4, 2, [2.5, 'C4'], [3, 'A3', 0.42]),
    ...phrase(5, 1, [0, 'D4', 0.45]),
    ...phrase(5, 3, [2, 'G#4'], [2.5, 'F#4']),
    ...phrase(6, 1, [0.5, 'E4'], [1, 'C4', 0.52]),
    ...phrase(7, 2, [0, 'Bb3'], [0.5, 'D4'], [1, 'F4', 0.62]),
    ...phrase(7, 3, [3.5, 'E4']),
    ...phrase(8, 1, [1.5, 'D4'], [2, 'C#4', 0.47]),
  ],
  trumpets: [
    ...phrase(1, 2, [2, 'A4'], [2.5, 'C5'], [3, 'F5', 0.68]),
    ...phrase(2, 3, [2, 'D5', 0.42]),
    ...phrase(2, 1, [3.5, 'B4', 0.38]),
    ...phrase(3, 2, [1.5, 'B4'], [2, 'D5'], [2.5, 'E5', 0.65]),
    ...phrase(4, 1, [2, 'A5', 0.39, 'staccato']),
    ...phrase(5, 1, [0.5, 'D5'], [1, 'F5'], [1.5, 'A5']),
    ...phrase(5, 3, [2, 'G#5', 0.68]),
    ...phrase(6, 2, [1.5, 'E5'], [2, 'F#5'], [2.5, 'A5', 0.5]),
    ...phrase(7, 3, [1.5, 'G5'], [2, 'E5', 0.35]),
    ...phrase(8, 1, [0, 'G5'], [0.5, 'Bb5'], [1, 'D6', 0.36]),
    ...phrase(8, 3, [2, 'C#6', 0.48, 'short']),
  ],
  saxes: [
    ...phrase(1, 3, [1.5, 'D5', 0.45]),
    ...phrase(2, 1, [0, 'D5'], [0.5, 'B4'], [1, 'A4'], [1.5, 'G4', 0.59]),
    ...phrase(3, 3, [3.5, 'G4']),
    ...phrase(4, 1, [0, 'C5'], [0.5, 'A4'], [1, 'G4'], [1.5, 'F4', 0.43]),
    ...phrase(4, 3, [3.5, 'A4']),
    ...phrase(5, 2, [2.5, 'B4'], [3, 'G#4'], [3.5, 'B4']),
    ...phrase(6, 1, [0, 'C5', 0.43]),
    ...phrase(6, 2, [3, 'A4'], [3.5, 'F#4']),
    ...phrase(7, 3, [0, 'G4', 0.43]),
    ...phrase(7, 1, [2, 'E5'], [2.5, 'D5'], [3, 'C5', 0.44]),
    ...phrase(8, 2, [1, 'Bb4'], [1.5, 'G4']),
    ...phrase(8, 3, [2, 'G4', 0.48, 'short']),
  ],
};

export const RIFFS = { A: head, B: bridge };

// Walking lines, in concert pitch. The fourth beat aims at the *register* of
// the next root. In particular D# resolves up to E, not down an octave.
export const WALK = {
  A: [
    'D2 E2 F#2 E2 | C2 D2 B1 D#2 | E2 F#2 G2 B2 | G2 Bb2 C3 G2',
    'F#2 A2 B2 F#2 | E2 G2 A2 C#2 | D2 C#2 B1 A1 | Bb1 C2 A1 C#2',
  ],
  B: [
    'D2 F2 A2 F2 | G2 F2 E2 D2 | C2 D2 E2 G2 | F2 E2 D2 C2',
    'B1 D2 E2 G#2 | A2 E2 D2 F#2 | G2 D2 C2 D2 | E2 Bb1 A1 C#2',
  ],
};

export const DRIVE = {
  A: [
    'D2 F#2 A2 E2 | C2 E2 B1 D#2 | E2 G2 B2 A2 | G2 D2 C2 E2',
    'F#2 C#2 B1 D#2 | E2 B1 A1 C#2 | D2 F#2 B1 C#2 | Bb1 D2 A1 C#2',
  ],
  B: [
    'D2 E2 F2 A2 | G2 B2 G2 D2 | C2 E2 G2 E2 | F2 C2 A1 C2',
    'B1 F2 E2 G#2 | A2 E2 D2 F#2 | G2 Bb2 C3 G2 | E2 D2 A1 C#2',
  ],
};

export const walkNotes = (line) => line.join(' ').split(/(?:\s|\|)+/).map(n);
