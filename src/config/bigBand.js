/**
 * Jazz big band mapped onto one MIDI port (16 channels, one instrument each).
 *
 * `sections` are what the conductor addresses. Each has three written passages
 * (`passages`, level 1 to 3, from sparse to full cry) and may also rest
 * (level 0). `patch` is the Logic Pro instrument for docs/logic-setup.md;
 * `range` is the concert-pitch [low, high] MIDI note range the score must stay
 * inside (checked by test/bigBand.test.js).
 */
const part = (id, channel, name, patch, range) => ({ id, channel, name, patch, range });

export const SWING_BPM = 114;
export const DRUM_CHANNEL = 10;
export const KEYSWITCH = { sustain: 24, expressive: 26, short: 28, staccato: 29, fall: 33 };

export const BIG_BAND_SECTIONS = [
  {
    id: 'saxes',
    passages: [['领吹短句','Lead'],['和声问答','Soli'],['切分追句','Chase']].map(([name, english]) => ({ name, english })),
    index: '01',
    name: '萨克斯组',
    english: 'Sax Section',
    role: 'SOLI',
    color: '#f0b84d',
    parts: [
      part('alto1', 1, 'Alto Sax 1', 'Studio Alto Sax 1', [56, 80]),
      part('alto2', 2, 'Alto Sax 2', 'Studio Alto Sax 2', [56, 80]),
      part('tenor1', 3, 'Tenor Sax 1', 'Studio Tenor Sax 1', [49, 76]),
      part('tenor2', 4, 'Tenor Sax 2', 'Studio Tenor Sax 2', [49, 76]),
      part('bari', 5, 'Baritone Sax', 'Studio Baritone Sax', [37, 68]),
    ],
  },
  {
    id: 'trumpets',
    passages: [['短促点缀','Stabs'],['应答乐句','Riffs'],['高音领奏','Lead']].map(([name, english]) => ({ name, english })),
    index: '02',
    name: '小号组',
    english: 'Trumpets',
    role: 'SHOUT',
    color: '#ff8e76',
    parts: [
      part('trumpet1', 6, 'Trumpet 1', 'Studio Trumpet 1', [55, 86]),
      part('trumpet2', 7, 'Trumpet 2', 'Studio Trumpet 2', [55, 84]),
      part('trumpet3', 8, 'Trumpet 3', 'Studio Trumpet 3', [55, 82]),
      part('trumpet4', 9, 'Trumpet 4', 'Studio Trumpet 4', [55, 82]),
    ],
  },
  {
    id: 'trombones',
    passages: [['低声回应','Reply'],['接句对答','Counterline'],['切分重音','Punches']].map(([name, english]) => ({ name, english })),
    index: '03',
    name: '长号组',
    english: 'Trombones',
    role: 'REPLY',
    color: '#c9a6ff',
    parts: [
      part('trombone1', 11, 'Trombone 1', 'Studio Trombone 1', [40, 74]),
      part('trombone2', 12, 'Trombone 2', 'Studio Trombone 2', [40, 72]),
      part('trombone3', 13, 'Trombone 3', 'Studio Trombone 3', [40, 70]),
      part('bassTrombone', 14, 'Bass Trombone', 'Studio Bass Trombone', [34, 65]),
    ],
  },
  {
    id: 'piano',
    passages: [['疏朗伴奏','Sparse'],['摇摆伴奏','Comping'],['强力和弦','Driving']].map(([name, english]) => ({ name, english })),
    index: '04',
    name: '钢琴',
    english: 'Piano',
    role: 'COMP',
    color: '#78d7c7',
    parts: [part('piano', 15, 'Piano', 'Addictive Keys', [36, 96])],
  },
  {
    id: 'bass',
    passages: [['二拍律动','Two-feel'],['行走低音','Walking'],['强力行走','Driving']].map(([name, english]) => ({ name, english })),
    index: '05',
    name: '低音提琴',
    english: 'Upright Bass',
    role: 'WALK',
    color: '#9fd27a',
    parts: [part('bass', 16, 'Upright Bass', 'Ample Bass U', [28, 60])],
  },
  {
    id: 'drums',
    passages: [['刷子轻摇','Brushes'],['叮叮镲摇摆','Ride'],['全力推进','Shout']].map(([name, english]) => ({ name, english })),
    index: '06',
    name: '爵士鼓',
    english: 'Drums',
    role: 'SWING',
    color: '#8fb8ff',
    parts: [part('drums', DRUM_CHANNEL, 'Drums', 'Speakeasy', [35, 59])],
  },
];

export const BIG_BAND_PARTS = BIG_BAND_SECTIONS.flatMap((section) =>
  section.parts.map((item) => ({ ...item, sectionId: section.id })),
);

export const MAX_LEVEL = 3;

/**
 * What the band does by itself as the conductor asks for more: the level each
 * section plays at every step of intensity. A section the conductor has cued
 * by hand keeps its own level instead (see ConductorSession).
 */
export const TIERS = [
  { id: 'whisper', name: '低吟', english: 'WHISPER', levels: { saxes: 1, trumpets: 0, trombones: 0, piano: 1, bass: 1, drums: 1 } },
  { id: 'head', name: '主题', english: 'HEAD', levels: { saxes: 2, trumpets: 0, trombones: 1, piano: 1, bass: 2, drums: 2 } },
  { id: 'swing', name: '对答', english: 'SWING', levels: { saxes: 2, trumpets: 2, trombones: 2, piano: 2, bass: 2, drums: 2 } },
  { id: 'shout', name: '全奏', english: 'SHOUT', levels: { saxes: 3, trumpets: 3, trombones: 3, piano: 3, bass: 3, drums: 3 } },
];

/** Intensity (0..1) to tier, with a dead band so a hand near a border does not chatter. */
export const tierFor = (energy, current, margin = 0.035) => {
  const raw = Math.min(TIERS.length - 1, Math.max(0, Math.floor(energy * TIERS.length)));
  if (raw === current || current == null) return raw;
  const border = (raw > current ? raw : raw + 1) / TIERS.length;
  return Math.abs(energy - border) < margin ? current : raw;
};
