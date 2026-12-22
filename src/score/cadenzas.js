import { PIANO_CADENZA } from './pianoCadenza.js';
import { SAX_CADENZA } from './saxCadenza.js';
import { GUIDE } from './cadenza.js';

/** Every cadenza the conductor can allow, in the order they are offered. */
export const CADENZAS = [PIANO_CADENZA, SAX_CADENZA];

export const DEFAULT_CADENZA = PIANO_CADENZA.id;

export const cadenzaById = (id) => CADENZAS.find((cadenza) => cadenza.id === id) ?? PIANO_CADENZA;

export const cadenzaForScene = (sceneId) => CADENZAS.find(({ scene }) => scene.id === sceneId) ?? null;

/** Give a soloist room even when the conductor is leaning ahead or behind. */
export const soloPitches = (scene, start, end) => cadenzaForScene(scene).notes
  .filter(({ beat, length }) => beat < end + GUIDE.maxDrift && beat + length > start - GUIDE.maxDrift)
  .map(({ pitch }) => pitch);
