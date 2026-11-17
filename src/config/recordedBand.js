/**
 * The recorded big band: every passage of every section rendered in Logic
 * Pro and kept as an audio loop (docs/recorded-band.md). The stems and a
 * manifest listing them are written by scripts/prepare-band-stems.js.
 */
export const RECORDED_BAND_BASE = '/audio/band';
export const RECORDED_BAND_MANIFEST = `${RECORDED_BAND_BASE}/manifest.json`;

/** Crossfade when a section changes passage on the bar line (seconds). */
export const PASSAGE_CROSSFADE = 0.03;
