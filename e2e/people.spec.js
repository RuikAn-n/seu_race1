import { expect, test } from '@playwright/test';
import { setup } from './gestures.js';

// The conductor: left hand open at mid height, right hand in a fist (no two-hand gesture).
const CONDUCTOR = [[0.25, 0.5, 'open', 'left'], [0.5, 0.5, 'fist', 'right']];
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
  await page.evaluate((conductor) => window.__show([...conductor, [0.8, 0.5], [0.9, 0.5]], 1200), CONDUCTOR);
  await expect(page.locator('[data-people="2"]')).toBeAttached();
  // On the next swung subdivision the horns are the guest's, on their counterlines (passage 2).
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
