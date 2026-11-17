/**
 * A jazz drum kit synthesised with Web Audio, played by General MIDI note
 * number (the notes bigBandScore.js writes: DRUM). No samples to download
 * and nothing to license; a recorded kit can replace it later behind the
 * same play/stopAll interface.
 *
 * Cymbals and hi-hat use the classic bank of six detuned square waves, which
 * gives the inharmonic shimmer of metal; drums are pitched sine sweeps with
 * a little filtered noise for the stick or the snares.
 */

/** Ratios of the six square waves of the metal bank (after the TR-808). */
const METAL_RATIOS = [2, 3, 4.16, 5.43, 6.79, 8.21];

const TOM_PITCH = { 41: 82, 43: 98, 45: 110, 47: 131, 48: 147, 50: 175 };

export const createDrumKit = (context, destination) => {
  const noise = (() => {
    const length = context.sampleRate;
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
    return buffer;
  })();

  /** Every hit's output gain, so all notes off can damp what is still ringing. */
  const ringing = new Set();

  const envelope = (time, peak, decay, attack = 0.001) => {
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), time + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + attack + decay);
    gain.connect(destination);
    ringing.add(gain);
    const end = time + attack + decay + 0.05;
    setTimeout(() => ringing.delete(gain), (end - context.currentTime) * 1000 + 100);
    return { gain, end };
  };

  const noiseSource = (time, end, filters) => {
    const source = context.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    let node = source;
    filters.forEach(([type, frequency, q = 0.7]) => {
      const filter = context.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = frequency;
      filter.Q.value = q;
      node.connect(filter);
      node = filter;
    });
    source.start(time, Math.random() * 0.5);
    source.stop(end);
    return { source, out: node };
  };

  const metal = (time, end, fundamental, filters) => {
    const mix = context.createGain();
    mix.gain.value = 1 / METAL_RATIOS.length;
    METAL_RATIOS.forEach((ratio) => {
      const osc = context.createOscillator();
      osc.type = 'square';
      osc.frequency.value = fundamental * ratio;
      osc.connect(mix);
      osc.start(time);
      osc.stop(end);
    });
    let node = mix;
    filters.forEach(([type, frequency, q = 0.7]) => {
      const filter = context.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = frequency;
      filter.Q.value = q;
      node.connect(filter);
      node = filter;
    });
    return node;
  };

  const sweep = (time, end, from, to, sweepTime, type = 'sine') => {
    const osc = context.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, time);
    osc.frequency.exponentialRampToValueAtTime(to, time + sweepTime);
    osc.start(time);
    osc.stop(end);
    return osc;
  };

  const voices = {
    kick(time, level) {
      const body = envelope(time, level * 0.9, 0.32);
      sweep(time, body.end, 120, 46, 0.09).connect(body.gain);
      const click = envelope(time, level * 0.15, 0.012);
      noiseSource(time, click.end, [['highpass', 3000]]).out.connect(click.gain);
    },
    snare(time, level) {
      const snares = envelope(time, level * 0.55, 0.17);
      noiseSource(time, snares.end, [['highpass', 1500], ['peaking', 4500, 1]]).out.connect(snares.gain);
      const shell = envelope(time, level * 0.4, 0.09);
      sweep(time, shell.end, 240, 175, 0.05, 'triangle').connect(shell.gain);
    },
    sidestick(time, level) {
      const tick = envelope(time, level * 0.5, 0.045);
      sweep(time, tick.end, 1900, 1500, 0.02, 'triangle').connect(tick.gain);
      noiseSource(time, tick.end, [['bandpass', 3500, 2]]).out.connect(tick.gain);
    },
    hat(time, level, decay) {
      const env = envelope(time, level * 0.35, decay);
      metal(time, env.end, 40, [['bandpass', 10000, 0.8], ['highpass', 7000]]).connect(env.gain);
    },
    ride(time, level) {
      // A defined ping on top of a long wash, as a ride is played in swing.
      const ping = envelope(time, level * 0.22, 0.09);
      metal(time, ping.end, 70, [['bandpass', 6000, 1.2], ['highpass', 3500]]).connect(ping.gain);
      const wash = envelope(time, level * 0.12, 1.6, 0.004);
      metal(time, wash.end, 70, [['bandpass', 8000, 0.6], ['highpass', 5000]]).connect(wash.gain);
      const bell = envelope(time, level * 0.05, 0.5);
      sweep(time, bell.end, 2650, 2640, 0.4).connect(bell.gain);
    },
    crash(time, level) {
      const wash = envelope(time, level * 0.3, 2.2, 0.003);
      metal(time, wash.end, 55, [['highpass', 4000]]).connect(wash.gain);
      noiseSource(time, wash.end, [['highpass', 5000]]).out.connect(wash.gain);
    },
    tom(time, level, pitch) {
      const body = envelope(time, level * 0.7, 0.35);
      sweep(time, body.end, pitch * 1.5, pitch, 0.08).connect(body.gain);
      const stick = envelope(time, level * 0.1, 0.02);
      noiseSource(time, stick.end, [['bandpass', 2500, 1]]).out.connect(stick.gain);
    },
  };

  const play = (note, velocity, time) => {
    const at = Math.max(time, context.currentTime);
    const level = (velocity / 127) ** 1.6;
    if (note === 35 || note === 36) voices.kick(at, level);
    else if (note === 38 || note === 40) voices.snare(at, level);
    else if (note === 37) voices.sidestick(at, level);
    else if (note === 42) voices.hat(at, level, 0.05);
    else if (note === 44) voices.hat(at, level * 0.8, 0.07);
    else if (note === 46) voices.hat(at, level, 0.45);
    else if (note === 51 || note === 53 || note === 59) voices.ride(at, level);
    else if (note === 49 || note === 57 || note === 52 || note === 55) voices.crash(at, level);
    else if (TOM_PITCH[note]) voices.tom(at, level, TOM_PITCH[note]);
  };

  /** Damp everything still ringing (all notes off). */
  const stopAll = (time = context.currentTime) => {
    const at = Math.max(time, context.currentTime);
    ringing.forEach((gain) => {
      gain.gain.cancelScheduledValues(at);
      gain.gain.setTargetAtTime(0.0001, at, 0.03);
    });
    ringing.clear();
  };

  return { play, stopAll };
};
