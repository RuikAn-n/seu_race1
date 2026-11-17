// Minimal WAV reader and writer for preparing stems: PCM 16/24/32-bit and
// 32-bit float in, 16-bit PCM out. Channels are Float32Arrays in -1..1.

const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;

/** @returns {{ sampleRate: number, channels: Float32Array[] }} */
export const readWav = (buffer) => {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const tag = (offset) => String.fromCharCode(...buffer.subarray(offset, offset + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');

  let format = null;
  let data = null;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      let code = view.getUint16(body, true);
      if (code === FORMAT_EXTENSIBLE) code = view.getUint16(body + 24, true);
      format = {
        code,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bits: view.getUint16(body + 14, true),
      };
    } else if (id === 'data') {
      data = { offset: body, size: Math.min(size, buffer.length - body) };
    }
    offset = body + size + (size % 2);
  }
  if (!format || !data) throw new Error('WAV file without fmt or data chunk');

  const { code, channels: count, sampleRate, bits } = format;
  const bytes = bits / 8;
  const frames = Math.floor(data.size / (bytes * count));
  const channels = Array.from({ length: count }, () => new Float32Array(frames));
  const sample = (() => {
    if (code === FORMAT_FLOAT && bits === 32) return (at) => view.getFloat32(at, true);
    if (code !== FORMAT_PCM) throw new Error(`unsupported WAV format ${code}/${bits}-bit`);
    if (bits === 16) return (at) => view.getInt16(at, true) / 32768;
    if (bits === 24) return (at) => ((view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getInt8(at + 2) << 16)) / 8388608);
    if (bits === 32) return (at) => view.getInt32(at, true) / 2147483648;
    throw new Error(`unsupported PCM depth ${bits}-bit`);
  })();
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < count; channel += 1) {
      channels[channel][frame] = sample(data.offset + (frame * count + channel) * bytes);
    }
  }
  return { sampleRate, channels };
};

/** 16-bit PCM WAV; samples are clipped to -1..1. */
export const writeWav = ({ sampleRate, channels }) => {
  const count = channels.length;
  const frames = channels[0].length;
  const size = frames * count * 2;
  const out = Buffer.alloc(44 + size);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + size, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(FORMAT_PCM, 20);
  out.writeUInt16LE(count, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * count * 2, 28);
  out.writeUInt16LE(count * 2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(size, 40);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let channel = 0; channel < count; channel += 1) {
      const value = Math.max(-1, Math.min(1, channels[channel][frame]));
      out.writeInt16LE(Math.round(value * 32767), 44 + (frame * count + channel) * 2);
    }
  }
  return out;
};
