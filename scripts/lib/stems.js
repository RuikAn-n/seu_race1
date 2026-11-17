// Pure steps of preparing the recorded big band's stems (scripts/prepare-band-stems.js).

/** Lower-case letters and digits only: "01 Alto Sax 1.wav" -> "01altosax1wav". */
export const normalizeName = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Which exported file belongs to which part. Logic names files after the
 * track, often with a project prefix or a number; a file matches a part when
 * its name contains the part's name ("Trumpet 1" never takes "Trumpet 12"),
 * and among several the shortest file name wins.
 * @returns {{ matches: Map<string, string>, missing: string[] }} part id -> file
 */
export const matchPartFiles = (parts, files) => {
  const matches = new Map();
  const missing = [];
  parts.forEach((part) => {
    const wanted = normalizeName(part.name);
    const candidates = files.filter((file) => {
      const name = normalizeName(file.replace(/\.wav$/i, ''));
      if (!name.includes(wanted)) return false;
      // "trumpet1" must not match "trumpet10" or "trumpet12".
      const after = name[name.indexOf(wanted) + wanted.length];
      return !(after && /\d/.test(after) && /\d$/.test(wanted));
    });
    if (!candidates.length) {
      missing.push(part.name);
      return;
    }
    candidates.sort((a, b) => a.length - b.length);
    matches.set(part.id, candidates[0]);
  });
  return { matches, missing };
};

/** Sum audio of several parts into one stereo pair (mono parts go to both sides). */
export const mixdown = (tracks) => {
  const frames = Math.max(...tracks.map(({ channels }) => channels[0].length));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  tracks.forEach(({ channels }) => {
    const [l, r = l] = channels;
    for (let i = 0; i < l.length; i += 1) {
      left[i] += l[i];
      right[i] += r[i];
    }
  });
  return [left, right];
};

/**
 * One take as a seamless loop: `loopFrames` from `start`, with the next
 * `tailFrames` (the release ringing on after the last bar) added back onto
 * the beginning, where it would ring over the loop seam.
 */
export const cutLoop = (channels, start, loopFrames, tailFrames) => channels.map((channel) => {
  const loop = new Float32Array(loopFrames);
  for (let i = 0; i < loopFrames; i += 1) loop[i] = channel[start + i] ?? 0;
  for (let i = 0; i < tailFrames; i += 1) loop[i % loopFrames] += channel[start + loopFrames + i] ?? 0;
  return loop;
});

export const peakOf = (channels) => channels.reduce((peak, channel) => {
  let max = peak;
  for (let i = 0; i < channel.length; i += 1) max = Math.max(max, Math.abs(channel[i]));
  return max;
}, 0);
