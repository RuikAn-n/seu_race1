/**
 * Sound engines: 'stems' plays the three bundled loops; the big band is
 * played either live through MIDI ('midi', Logic Pro via the IAC bus) or
 * from its stems recorded in Logic ('recorded', any browser).
 */
export const BAND_ENGINES = ['midi', 'recorded'];

export const isBandEngine = (engine) => BAND_ENGINES.includes(engine);
