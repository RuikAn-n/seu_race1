// No camera here: hand-tracker frames are made up and handed to the session,
// the way HandTracker hands it real ones.
export const setup = () => {
  window.__midiSent = [];
  const output = {
    id: 'iac',
    name: 'IAC驱动程序 总线1',
    state: 'connected',
    send: (bytes, timestamp) => window.__midiSent.push({ bytes: [...bytes], timestamp }),
  };
  navigator.requestMIDIAccess = async () => ({ outputs: new Map([[output.id, output]]) });

  const FINGERS = [{ mcp: 5, dx: -0.03 }, { mcp: 9, dx: -0.01 }, { mcp: 13, dx: 0.01 }, { mcp: 17, dx: 0.03 }];
  const EXTENDED = { open: [1, 1, 1, 1], fist: [0, 0, 0, 0], point: [1, 0, 0, 0], two: [1, 1, 0, 0], three: [1, 1, 1, 0] };
  /** A hand with its palm at (x, y) in the mirrored picture the conductor sees. */
  const hand = (px, py, pose = 'open', side = 'right') => {
    const x = 1 - px;
    const y = py + 0.04;
    const points = Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
    for (let i = 1; i <= 4; i += 1) points[i] = { x: x - 0.02 * i, y: y - 0.02 * i, z: 0 };
    FINGERS.forEach(({ mcp, dx }, finger) => {
      const fx = x + dx;
      points[mcp] = { x: fx, y: y - 0.08, z: 0 };
      const out = EXTENDED[pose][finger];
      points[mcp + 1] = { x: fx, y: y - (out ? 0.12 : 0.11), z: 0 };
      points[mcp + 2] = { x: fx, y: y - (out ? 0.15 : 0.08), z: 0 };
      points[mcp + 3] = { x: fx, y: y - (out ? 0.18 : 0.06), z: 0 };
    });
    return { side, landmarks: points };
  };
  window.__frame = (timestamp, hands) => ({ timestamp, hands: hands.map((args) => hand(...args)), inferenceMs: 20 });
  let clock = 0;
  /** Show the session `hands` for `ms` of camera time, a frame every 33 ms. */
  window.__show = (hands, ms) => {
    const { session } = window.__conductorDebug;
    if (!clock) clock = performance.now();
    for (let end = clock + ms; clock < end; clock += 33) {
      session.handleHandFrame(window.__frame(clock, hands));
    }
  };
};
