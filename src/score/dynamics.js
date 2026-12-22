// CC11 sets the relative balance within the conductor's overall level.
// The reeds also use CC2 for the timbre of the breath, independently of CC1.
const expression = {
  alto1: 101, alto2: 86, tenor1: 89, tenor2: 85, bari: 80,
  trumpet1: 93, trumpet2: 83, trumpet3: 81, trumpet4: 79,
  trombone1: 91, trombone2: 84, trombone3: 82, bassTrombone: 79,
  piano: 105, bass: 121, drums: 122,
};

const midi = (value) => Math.min(127, Math.max(1, Math.round(value)));

/** Apply after articulation and ties. Polyphonic instruments get one lane per
 * channel, never one envelope per chord tone. All times are in score beats. */
export function performanceControls(notes) {
  const lanes = new Map();
  for (const event of notes) {
    if (event.isKeyswitch) continue;
    const key = event.part + ':' + event.variant;
    if (!lanes.has(key)) lanes.set(key, []);
    lanes.get(key).push(event);
  }
  const controls = [];
  for (const line of lanes.values()) {
    const { part, channel, sectionId, variant } = line[0];
    const sax = sectionId === 'saxes';
    const wind = sax || sectionId === 'trumpets' || sectionId === 'trombones';
    const last = new Map();
    const put = (start, controller, value, force = false) => {
      value = midi(value);
      if (!force && last.get(controller) === value) return;
      last.set(controller, value);
      controls.push({ part, channel, sectionId, variant, start, controller, value });
    };
    let previous = -1;
    for (const [index, { start, duration, velocity }] of line.entries()) {
      if (start - previous < 0.03) continue;
      previous = start;
      const endOfLine = !line[index + 1] || line[index + 1].start - start - duration > 0.16;
      const shaped = wind && duration >= (sax ? 0.25 : 0.5);
      const steps = shaped ? Math.max(4, Math.ceil(duration * 14)) : 1;
      for (let i = 0; i < steps; i++) {
        const u = i / steps;
        const at = start + u * duration;
        const arch = Math.sin(Math.PI * ((at % 16) / 16));
        const bloom = shaped ? Math.min(1, duration) * Math.sin(Math.PI * u ** (0.8 + channel * 0.025)) : 0;
        const release = shaped ? Math.max(0, (u - 0.53) / 0.47) * (endOfLine ? 1.35 : 0.36) : 0;
        const phrase = wind ? 10 * arch - 5 : 6 * arch - 3;
        const touch = wind ? (velocity - 75) * 0.12 : 2 * Math.cos(Math.PI * at);
        put(at, 11, expression[part] + phrase + touch + 9 * bloom - 14 * release, i === 0);
        if (sax) {
          const air = 24 + velocity * 0.61 + phrase + 12 * bloom - 16 * release;
          put(at, 2, air, i === 0);
        }
      }
    }
  }
  return controls.sort((a, b) => a.start - b.start);
}
