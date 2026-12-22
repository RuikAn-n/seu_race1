import { expect, test } from '@playwright/test';

const fakeMidi = () => {
  window.__midiSent = [];
  const output = {
    id: 'iac',
    name: 'IAC驱动程序 总线1',
    state: 'connected',
    send: (bytes, timestamp) => window.__midiSent.push({ bytes: [...bytes], timestamp }),
  };
  navigator.requestMIDIAccess = async () => ({ outputs: new Map([[output.id, output]]) });
};

const noteChannels = (page) => page.evaluate(() => [
  ...new Set(window.__midiSent.filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90).map(({ bytes }) => (bytes[0] & 15) + 1)),
]);

/**
 * Feeds hand frames straight into the session, as the tracker would. Hands are
 * given in the mirrored picture the conductor sees; landmarks are synthetic
 * (wrist, knuckles, and fingers that are either out or curled).
 */
const conduct = (page, { seconds, bpm = null, left = null, right = null }) =>
  page.evaluate(async ({ seconds, bpm, left, right }) => {
    const hand = (x, y, fingers) => {
      const points = Array.from({ length: 21 }, () => ({ x: 1 - x, y: y + 0.04, z: 0 }));
      [[5, -0.03], [9, -0.01], [13, 0.01], [17, 0.03]].forEach(([mcp, dx], finger) => {
        const fx = 1 - x + dx;
        const out = finger < fingers;
        [0.08, out ? 0.12 : 0.11, out ? 0.15 : 0.08, out ? 0.18 : 0.06].forEach((dy, joint) => {
          points[mcp + joint] = { x: fx, y: y + 0.04 - dy, z: 0 };
        });
      });
      return points;
    };
    // 4/4 figure: ictus points and the lift into each.
    const figure = [[0.7, 0.72, 0.24], [0.61, 0.7, 0.07], [0.82, 0.7, 0.08], [0.74, 0.68, 0.07]];
    const { session } = window.__conductorDebug;
    const started = performance.now();
    for (;;) {
      const elapsed = (performance.now() - started) / 1000;
      if (elapsed > seconds) break;
      const hands = [];
      if (bpm) {
        const beats = elapsed / (60 / bpm);
        const s = beats % 1;
        const from = figure[(Math.floor(beats) + 3) % 4];
        const to = figure[Math.floor(beats) % 4];
        const eased = s * s * (3 - 2 * s);
        hands.push({ side: 'right', landmarks: hand(from[0] + (to[0] - from[0]) * eased, from[1] + (to[1] - from[1]) * eased - to[2] * Math.sin(Math.PI * s) ** 1.2, 4) });
      }
      if (left) hands.push({ side: 'left', landmarks: hand(left.x, left.y, left.fingers) });
      if (right) hands.push({ side: 'right', landmarks: hand(right.x, right.y, right.fingers) });
      session.handleHandFrame({ timestamp: performance.now(), hands, inferenceMs: 1 });
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }, { seconds, bpm, left, right });

const bandState = (page) => page.evaluate(() => {
  const { band, transport } = window.__conductorDebug.snapshot();
  return { ...band, tempo: transport.tempo, running: transport.running };
});

// A synthetic camera, for the count-in test: it needs the camera running.
test.use({
  launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] },
  permissions: ['camera'],
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(fakeMidi);
});

test('big band engine plays through MIDI and can switch back to the stems', async ({ page }) => {
  await page.goto('/');

  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.track-card')).toHaveCount(6);
  await expect(page.locator('.stage-plan .zone-section')).toHaveCount(6);
  await expect(page.getByLabel('MIDI 输出端口')).toHaveValue('iac');

  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-active-track-count', '6');
  await page.waitForTimeout(1500);

  const channels = await noteChannels(page);
  expect(channels).toContain(10); // drums
  expect(channels).toContain(16); // bass
  expect(channels).toContain(1); // lead alto has the tune
  expect(channels).not.toContain(6); // trumpets rest until asked for

  await page.getByRole('button', { name: '内置音轨' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'false');
  const panic = await page.evaluate(() => window.__midiSent.filter(({ bytes }) => bytes[1] === 123).length);
  expect(panic).toBeGreaterThanOrEqual(16);

  await expect(page.locator('.track-card')).toHaveCount(3);
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-active-track-count', '3');
});

// Keep the browser's real decode and playback path, but control when the fetch settles.
const holdAudio = async (page, { pianoOnly = false, fail = false } = {}) => {
  const matches = (url) => url.pathname.endsWith('.flac') &&
    (!pianoOnly || decodeURIComponent(url.pathname) === '/audio/工作室大钢琴.flac');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await page.route(matches, async (route) => {
    await gate;
    if (fail) await route.abort('failed');
    else await route.continue();
  });
  return { release, requested: page.waitForRequest((request) => matches(new URL(request.url()))) };
};

test('switching to MIDI while loops load leaves playback stopped until it is started again', async ({ page }) => {
  await page.goto('/');
  const audio = await holdAudio(page);
  const loading = page.evaluate(() => window.__conductorDebug.session.startPlayback());
  try {
    await audio.requested;
    await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
    await expect(page.locator('.track-card')).toHaveCount(6);
  } finally {
    audio.release();
    await loading;
  }

  const mixer = page.locator('.mixer-panel');
  await expect(mixer).toHaveAttribute('data-playing', 'false');
  await expect(mixer).toHaveAttribute('data-active-track-count', '0');
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(mixer).toHaveAttribute('data-active-track-count', '6');
});

test('deselecting all tracks during loading cancels the original start', async ({ page }) => {
  await page.goto('/');
  const audio = await holdAudio(page);
  const loading = page.evaluate(() => window.__conductorDebug.session.startPlayback());
  try {
    await audio.requested;
    for (const track of await page.locator('.track-card').all()) await track.click();
  } finally {
    audio.release();
    await loading;
  }
  const mixer = page.locator('.mixer-panel');
  await expect(mixer).toHaveAttribute('data-playing', 'false');
  await expect(mixer).toHaveAttribute('data-active-track-count', '0');
});

test('an old piano rejoin cannot restart its MIDI counterpart after switching sources', async ({ page }) => {
  await page.goto('/');
  await page.locator('.track-card').first().click();
  await page.getByRole('button', { name: '开始循环播放' }).click();
  const mixer = page.locator('.mixer-panel');
  await expect(mixer).toHaveAttribute('data-active-track-count', '2');

  const audio = await holdAudio(page);
  const rejoin = page.evaluate(() => window.__conductorDebug.session.toggleTrack('piano'));
  const midiPianoStart = () => page.evaluate(() => window.__conductorDebug.session.engines.midi.active.get('piano'));
  let startedAt;
  try {
    await audio.requested;
    await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
    await expect(page.locator('.track-card')).toHaveCount(6);
    await page.getByRole('button', { name: '开始循环播放' }).click();
    await expect(mixer).toHaveAttribute('data-active-track-count', '6');
    startedAt = await midiPianoStart();
  } finally {
    audio.release();
    await rejoin;
  }
  expect(await midiPianoStart()).toBe(startedAt);
});

test('deselecting a pending piano lets the remaining tracks start even if its load fails', async ({ page }) => {
  await page.goto('/');
  const audio = await holdAudio(page, { pianoOnly: true, fail: true });
  const mixer = page.locator('.mixer-panel');
  const starting = page.evaluate(() => window.__conductorDebug.session.startPlayback());
  try {
    await audio.requested;
    await page.locator('.track-card').first().click();
    await expect(mixer).toHaveAttribute('data-active-track-count', '2');
  } finally {
    audio.release();
    await starting;
  }
  await expect(mixer).toHaveAttribute('data-playing', 'true');
  await expect(mixer).toHaveAttribute('data-active-track-count', '2');
});

test('a failed loop load cannot stop a new MIDI performance', async ({ page }) => {
  await page.goto('/');
  const audio = await holdAudio(page, { pianoOnly: true, fail: true });
  const loading = page.evaluate(() => window.__conductorDebug.session.startPlayback());
  const mixer = page.locator('.mixer-panel');
  try {
    await audio.requested;
    await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
    await expect(page.locator('.track-card')).toHaveCount(6);
    await page.getByRole('button', { name: '开始循环播放' }).click();
    await expect(mixer).toHaveAttribute('data-active-track-count', '6');
  } finally {
    audio.release();
    await loading;
  }
  await expect(mixer).toHaveAttribute('data-active-track-count', '6');
  expect(await page.evaluate(() => window.__conductorDebug.session.state.audioNotice)).toBe('');
});

test('an individual passage responds on the swing grid, with the full band following on the bar line', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByRole('checkbox', { name: '随机华彩' }).uncheck();
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await page.waitForTimeout(300);

  await expect(page.locator('.zone[data-zone="trumpets"]')).toHaveAttribute('data-level', '0');
  await page.getByRole('button', { name: '小号组第 3 乐段：高音领奏' }).click();
  await expect(page.locator('.zone[data-zone="trumpets"]')).toHaveAttribute('data-level', '3', { timeout: 900 });
  await page.waitForTimeout(1200);
  expect(await noteChannels(page)).toContain(6);
  expect((await bandState(page)).pins).toEqual({ trumpets: 3 });

  // Taking the whole band to the top takes the pinned section with it.
  await page.getByRole('button', { name: '全奏 SHOUT' }).click();
  await expect(page.locator('.ladder')).toHaveAttribute('data-tier', '3', { timeout: 4000 });
  const state = await bandState(page);
  expect(state.pins).toEqual({});
  expect(Object.values(state.levels)).toEqual([3, 3, 3, 3, 3, 3]);

  await page.locator('.scene-tab', { hasText: '桥段' }).click();
  await expect(page.locator('.lead-sheet')).toHaveAttribute('data-scene', 'B', { timeout: 12_000 });
  await expect(page.locator('.changes li').first()).toContainText('Dm9');
});

test('gestures conduct the band: beat pattern, intensity and cues to a section', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByRole('checkbox', { name: '随机华彩' }).uncheck();
  await page.getByRole('button', { name: '开始循环播放' }).click();

  // Right hand beats 4/4 at 120: the band leaves its 90 and follows.
  await conduct(page, { seconds: 5, bpm: 120 });
  const followed = await bandState(page);
  expect(Math.abs(followed.tempo * 90 - 120)).toBeLessThan(9);
  await expect(page.locator('.beat-block')).toHaveAttribute('data-conducted-beat', /[1-4]/);

  // Two fingers held over the trumpets: their second passage. The cue shows as it builds.
  const cue = conduct(page, { seconds: 1.1, left: { x: 0.7, y: 0.15, fingers: 2 } });
  await expect(page.locator('.arming-banner')).toContainText('小号组');
  await cue;
  await expect(page.locator('.zone[data-zone="trumpets"]')).toHaveAttribute('data-level', '2', { timeout: 4000 });
  // A fist over the piano: out.
  await conduct(page, { seconds: 0.9, left: { x: 0.2, y: 0.85, fingers: 0 } });
  await expect(page.locator('.zone[data-zone="piano"]')).toHaveAttribute('data-level', '0', { timeout: 3000 });
  // Three fingers shown to the saxes while the trumpets and piano stay as they were cued.
  await conduct(page, { seconds: 1.1, left: { x: 0.7, y: 0.85, fingers: 3 } });
  await expect(page.locator('.zone[data-zone="saxes"]')).toHaveAttribute('data-level', '3', { timeout: 4000 });
  expect((await bandState(page)).pins).toEqual({ trumpets: 2, piano: 0, saxes: 3 });

  // With three sections cued apart, both hands showing two fingers still change the chorus...
  const hands = (fingers) => ({ left: { x: 0.3, y: 0.5, fingers }, right: { x: 0.7, y: 0.5, fingers } });
  await conduct(page, { seconds: 1, ...hands(2) });
  await expect(page.locator('.lead-sheet')).toHaveAttribute('data-scene', 'B', { timeout: 12_000 });
  expect((await bandState(page)).pins).toEqual({ trumpets: 2, piano: 0, saxes: 3 });
  // ...and both hands open bring everyone back together.
  await conduct(page, { seconds: 1, ...hands(4) });
  await expect(page.locator('.zone[data-zone="piano"]')).not.toHaveAttribute('data-level', '0', { timeout: 4000 });
  expect((await bandState(page)).pins).toEqual({});

  // Open hand lifted high: everybody to the shout.
  await conduct(page, { seconds: 1.5, left: { x: 0.25, y: 0.08, fingers: 4 } });
  await expect(page.locator('.ladder')).toHaveAttribute('data-tier', '3', { timeout: 4000 });
  expect(Object.values((await bandState(page)).levels)).toEqual([3, 3, 3, 3, 3, 3]);

  // Both fists: the band stops at the bar line.
  await conduct(page, { seconds: 1, ...hands(0) });
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'false', { timeout: 4000 });
});

test('the beating right hand is never taken for a cue, even when the tracker mislabels it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByRole('button', { name: '开始循环播放' }).click();
  const before = await bandState(page);
  // A fist beating time across the horn rows, called "left" by the tracker one frame in three.
  await page.evaluate(() => {
    const { session } = window.__conductorDebug;
    const original = session.handleHandFrame.bind(session);
    let n = 0;
    session.handleHandFrame = (frame) => original({
      ...frame,
      hands: frame.hands.map((hand) => ({
        ...hand,
        side: (n += 1) % 3 === 0 ? 'left' : hand.side,
        landmarks: hand.landmarks.map((point, index) => (index % 4 === 0 && index > 4 ? { ...point, y: hand.landmarks[0].y - 0.06 } : point)),
      })),
    });
  });
  await conduct(page, { seconds: 6, bpm: 100 });
  const after = await bandState(page);
  expect(after.pins).toEqual({});
  expect(after.levels).toEqual(before.levels);
  expect(Math.abs(after.tempo * 90 - 100)).toBeLessThan(8);
});

test('a cut-off still waiting for its bar line does not stop a performance started after it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');

  // Both fists asked for the final cut-off; it falls due at the end of the bar, 1.5 s away.
  // Before then the band is stopped and started again.
  await page.evaluate(async () => {
    const { session } = window.__conductorDebug;
    session.executeIntent({ ruleId: 'cut-off', actions: [{ type: 'stopPlayback' }] }, session.renderer.now + 1.5);
    session.stopPlayback(false);
    await session.startPlayback();
  });
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');
  await page.waitForTimeout(2500);
  // The old cut-off was for the performance that already stopped.
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');
});

test('browsers without Web MIDI keep working on the stems', async ({ page }) => {
  await page.addInitScript(() => {
    delete Navigator.prototype.requestMIDIAccess;
    delete navigator.requestMIDIAccess;
  });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' })).toBeDisabled();
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-active-track-count', '3');
});

test('a machine with no MIDI ports stays on the stems with a notice', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.requestMIDIAccess = async () => ({ outputs: new Map() });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.audio-notice')).toContainText('没有可用的 MIDI 端口');
  await expect(page.locator('.track-card')).toHaveCount(3);
});

test.describe('count-in', () => {
  test('the band enters on the downbeat after one conducted bar, at the conducted tempo', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
    await page.getByRole('button', { name: '启动摄像头' }).click();
    await expect(page.locator('.connection-state')).toHaveText('实时识别中', { timeout: 30_000 });
    // Keep the camera "on" but let the test supply the hands.
    await page.evaluate(() => window.__conductorDebug.session.tracker.stop());

    await page.getByRole('button', { name: '跟我起拍' }).click();
    await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'false');
    const armedAt = await page.evaluate(() => performance.now());
    await conduct(page, { seconds: 4, bpm: 108 });

    await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');
    const state = await bandState(page);
    expect(Math.abs(state.tempo * 90 - 108)).toBeLessThan(8);
    // First note: on the beat after the fourth ictus (4 beats at 108 = 2.22 s), give or take a frame.
    const first = await page.evaluate(() => Math.min(...window.__midiSent
      .filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90 && bytes[1] > 33).map(({ timestamp }) => timestamp)));
    const beat = 60_000 / 108;
    expect(Math.abs(first - armedAt - 5 * beat)).toBeLessThan(260);
  });
});
