import { expect, test } from '@playwright/test';

// No camera here: hand-tracker frames are made up and handed to the session,
// the way HandTracker hands it real ones.
const setup = () => {
  window.__midiSent = [];
  const output = {
    id: 'iac',
    name: 'IAC驱动程序 总线1',
    state: 'connected',
    send: (bytes, timestamp) => window.__midiSent.push({ bytes: [...bytes], timestamp }),
  };
  navigator.requestMIDIAccess = async () => ({ outputs: new Map([[output.id, output]]) });

  const FINGERS = [{ mcp: 5, dx: -0.03 }, { mcp: 9, dx: -0.01 }, { mcp: 13, dx: 0.01 }, { mcp: 17, dx: 0.03 }];
  const EXTENDED = { open: [1, 1, 1, 1], fist: [0, 0, 0, 0] };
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
  let clock = 0;
  /** Show the session `hands` for `ms` of camera time, a frame every 33 ms. */
  window.__show = (hands, ms) => {
    const { session } = window.__conductorDebug;
    if (!clock) clock = performance.now();
    for (let end = clock + ms; clock < end; clock += 33) {
      session.handleHandFrame({ timestamp: clock, hands: hands.map((args) => hand(...args)), inferenceMs: 20 });
    }
  };
};

// The conductor: left hand open at mid height, right hand in a fist (no two-hand gesture).
const CONDUCTOR = [[0.25, 0.5, 'open', 'left'], [0.5, 0.5, 'fist', 'right']];
const DUET = [...CONDUCTOR, [0.8, 0.5], [0.9, 0.5]];
const snapshot = (page) => page.evaluate(() => window.__conductorDebug.snapshot().band);

test('a second person beside the conductor takes the horns, raises them, and gives them back on leaving', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(setup);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.track-card')).toHaveCount(6);
  await page.evaluate(() => window.__conductorDebug.session.setParam('tempo', 1.6, { force: true }));
  await page.getByRole('button', { name: '开始循环播放' }).click();

  await page.evaluate((conductor) => window.__show(conductor, 600), CONDUCTOR);
  expect((await snapshot(page)).guest).toBeNull();

  // A guest steps up on the right with both hands at mid height, and stays.
  await page.evaluate((hands) => window.__show(hands, 1200), DUET);
  await expect(page.locator('[data-people="2"]')).toBeAttached();
  // On the next bar line the horns are the guest's, on their counterlines (passage 2).
  await expect.poll(async () => (await snapshot(page)).guest?.level, { timeout: 5000 }).toBe(2);
  let band = await snapshot(page);
  for (const id of ['saxes', 'trumpets', 'trombones']) expect(band.levels[id]).toBe(2);
  await expect(page.locator('.is-guest')).toHaveCount(3);
  await expect(page.getByRole('button', { name: '小号组第 3 乐段：高音领奏' })).toBeDisabled();

  // Hands up high: the horns go to their loudest passage.
  await page.evaluate((conductor) => window.__show([...conductor, [0.8, 0.12], [0.9, 0.12]], 900), CONDUCTOR);
  await expect.poll(async () => (await snapshot(page)).guest?.level, { timeout: 5000 }).toBe(3);

  // The conductor's cue for a horn section is not taken while the guest leads them.
  await page.evaluate(() => window.__conductorDebug.session.setSectionLevel('trumpets', 1));
  await page.waitForTimeout(2200);
  band = await snapshot(page);
  expect(band.levels.trumpets).toBe(3);
  await expect(page.locator('body')).toContainText('管乐三组现在由第二位指挥带领');

  // A fist rests the horns.
  await page.evaluate((conductor) => window.__show([...conductor, [0.85, 0.3, 'fist']], 900), CONDUCTOR);
  await expect.poll(async () => (await snapshot(page)).levels.saxes, { timeout: 5000 }).toBe(0);

  // The guest walks off: after a moment the horns follow the band again.
  await page.evaluate((conductor) => window.__show(conductor, 2000), CONDUCTOR);
  await expect(page.locator('[data-people="1"]')).toBeAttached();
  await expect.poll(async () => (await snapshot(page)).guest, { timeout: 5000 }).toBeNull();
  band = await snapshot(page);
  expect(band.levels.saxes).toBeGreaterThan(0);
  await expect(page.locator('.is-guest')).toHaveCount(0);
});

test('a guest recognised before switching to MIDI takes the horns', async ({ page }) => {
  await page.addInitScript(setup);
  await page.goto('/');
  await page.evaluate((hands) => window.__show(hands, 600), CONDUCTOR);
  await page.evaluate((hands) => window.__show(hands, 1200), DUET);
  await expect(page.locator('[data-people="2"]')).toBeAttached();

  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.is-guest')).toHaveCount(3);
  await expect(page.locator('.zone[data-zone="trumpets"]')).toHaveAttribute('data-level', '2');
});

test('a guest who left while using the stems no longer controls the horns on return to MIDI', async ({ page }) => {
  await page.addInitScript(setup);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.evaluate((hands) => window.__show(hands, 600), CONDUCTOR);
  await page.evaluate((hands) => window.__show(hands, 1200), DUET);
  await expect(page.locator('.is-guest')).toHaveCount(3);

  await page.getByRole('button', { name: '内置音轨' }).click();
  await page.evaluate((hands) => window.__show(hands, 2000), CONDUCTOR);
  await expect(page.locator('[data-people="1"]')).toBeAttached();
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.is-guest')).toHaveCount(0);
  const cue = page.getByRole('button', { name: '小号组第 3 乐段：高音领奏' });
  await cue.click();
  await expect(page.locator('.zone[data-zone="trumpets"]')).toHaveAttribute('data-level', '3');
});

test('a replacement guest takes over at the entry level after a source switch', async ({ page }) => {
  await page.addInitScript(setup);
  await page.goto('/');
  const midi = page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' });
  const trumpets = page.locator('.zone[data-zone="trumpets"]');
  await midi.click();
  await page.evaluate((hands) => window.__show(hands, 600), CONDUCTOR);
  await page.evaluate((hands) => window.__show(hands, 1200), DUET);
  await page.evaluate((hands) => window.__show([...hands, [0.8, 0.15], [0.9, 0.15]], 900), CONDUCTOR);
  await expect(trumpets).toHaveAttribute('data-level', '3');

  await page.getByRole('button', { name: '内置音轨' }).click();
  await page.evaluate((hands) => window.__show(hands, 2000), CONDUCTOR);
  await expect(page.locator('[data-people="1"]')).toBeAttached();
  await page.evaluate((hands) => window.__show(hands, 1200), DUET);
  await expect(page.locator('[data-people="2"]')).toBeAttached();
  await midi.click();
  await expect(page.locator('.is-guest')).toHaveCount(3);
  await expect(trumpets).toHaveAttribute('data-level', '2');
});

const useControlledAudioClock = (page) =>
  page.evaluate(() => {
    const { session } = window.__conductorDebug;
    let now = 100;
    session.engines.midi.clock = () => now;
    window.__stepAudio = (seconds) => {
      now = 100 + seconds;
      session.scheduler.tick();
    };
  });

test('a held fist before guest takeover is applied at the handover', async ({ page }) => {
  await page.addInitScript(setup);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await useControlledAudioClock(page);
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');
  await page.evaluate((hands) => {
    window.__stepAudio(0.1);
    window.__show(hands, 600);
    window.__show([...hands, [0.8, 0.2, 'fist'], [0.9, 0.5]], 1600);
    window.__stepAudio(0.65);
    window.__stepAudio(2.65);
  }, CONDUCTOR);

  await expect(page.locator('.is-guest')).toHaveCount(3);
  await expect(page.locator('.zone[data-zone="trumpets"]')).toHaveAttribute('data-level', '0');
});

test('the guest’s newer fist cancels an older pending level change', async ({ page }) => {
  await page.addInitScript(setup);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await useControlledAudioClock(page);
  await page.evaluate((hands) => window.__show(hands, 600), CONDUCTOR);
  await page.evaluate((hands) => window.__show(hands, 1200), DUET);
  await expect(page.locator('.is-guest')).toHaveCount(3);
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');

  await page.evaluate((hands) => {
    window.__stepAudio(0.1);
    window.__show([...hands, [0.8, 0.12], [0.9, 0.12]], 650);
    window.__stepAudio(0.7);
    window.__show([...hands, [0.85, 0.30, 'fist']], 650);
    window.__stepAudio(1.31);
  }, CONDUCTOR);
  const trumpets = page.locator('.zone[data-zone="trumpets"]');
  await expect(trumpets).toHaveAttribute('data-level', '0');
  await page.evaluate(() => window.__stepAudio(2.65));
  await expect(trumpets).toHaveAttribute('data-level', '0');
});
