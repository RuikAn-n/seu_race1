/** Minimal Standard MIDI File (format 1) writer. */

const vlq = (value) => {
  const bytes = [value & 0x7f];
  for (let rest = value >> 7; rest > 0; rest >>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
};

const u32 = (value) => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const chunk = (id, body) => [...Buffer.from(id, 'ascii'), ...u32(body.length), ...body];
const meta = (type, data) => [0xff, type, ...vlq(data.length), ...data];

const trackBytes = (name, events) => {
  const body = [0, ...meta(0x03, [...Buffer.from(name, 'utf8')])];
  let previous = 0;
  [...events].sort((a, b) => a.tick - b.tick || a.order - b.order).forEach(({ tick, bytes }) => {
    body.push(...vlq(tick - previous), ...bytes);
    previous = tick;
  });
  body.push(0, ...meta(0x2f, []));
  return chunk('MTrk', body);
};

/** @param tracks [{ name, channel (1-16), notes: [{ start, duration, note, velocity }] }] in beats */
export const writeMidiFile = ({ ppq = 480, bpm, beatsPerBar, tracks }) => {
  const tempo = Math.round(60000000 / bpm);
  const conductor = trackBytes('Conductor', [
    { tick: 0, order: 0, bytes: meta(0x51, [(tempo >> 16) & 255, (tempo >> 8) & 255, tempo & 255]) },
    { tick: 0, order: 1, bytes: meta(0x58, [beatsPerBar, 2, 24, 8]) },
  ]);

  const body = tracks.map(({ name, channel, notes, controls = [] }) => {
    const status = channel - 1;
    const events = notes.flatMap(({ start, duration, note, velocity }) => [
      { tick: Math.round(start * ppq), order: 1, bytes: [0x90 | status, note, velocity] },
      { tick: Math.round((start + duration) * ppq), order: 0, bytes: [0x80 | status, note, 0] },
    ]);
    for (const { start, controller, value } of controls) {
      events.push({ tick: Math.round(start * ppq), order: -1, bytes: [0xb0 | status, controller, value] });
    }
    return trackBytes(name, events);
  });

  const header = chunk('MThd', [0, 1, 0, tracks.length + 1, (ppq >> 8) & 255, ppq & 255]);
  return Uint8Array.from([...header, ...conductor, ...body.flat()]);
};
