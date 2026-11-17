import { expect, test } from '@playwright/test';

const LOOP_SECONDS = (8 * 4 * 60) / 90;
const SECTIONS = ['saxes', 'trumpets', 'trombones', 'piano', 'bass', 'drums'];
const VARIANTS = ['A:1', 'A:2', 'A:3', 'B:1', 'B:2', 'B:3'];

/** A quiet 220 Hz loop of exactly one chorus, standing in for a stem exported from Logic. */
const stemWav = (() => {
  const sampleRate = 8000;
  const frames = Math.round(LOOP_SECONDS * sampleRate);
  const out = Buffer.alloc(44 + frames * 2);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + frames * 2, 4);
  out.write('WAVEfmt ', 8, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i += 1) out.writeInt16LE(Math.round(2000 * Math.sin((2 * Math.PI * 220 * i) / sampleRate)), 44 + i * 2);
  return out;
})();

const manifest = {
  bpm: 90,
  beatsPerBar: 4,
  bars: 8,
  loopSeconds: LOOP_SECONDS,
  sampleRate: 8000,
  gain: 1,
  stems: Object.fromEntries(SECTIONS.map((section) => [
    section,
    Object.fromEntries(VARIANTS.map((variant) => [variant, `${section}-${variant.replace(':', '')}.wav`])),
  ])),
};

const playing = (page) => page.evaluate(() => window.__conductorDebug.session.engines.recorded.debugSnapshot().playing);

test('without recorded stems the engine explains how to make them and stays on the loops', async ({ page }) => {
  await page.route('**/audio/band/manifest.json', (route) => route.fulfill({ status: 404, body: 'not found' }));
  await page.goto('/');
  await page.getByRole('button', { name: '大乐队录音' }).click();
  await expect(page.locator('.audio-notice')).toContainText('还没有大乐队录音');
  await expect(page.locator('.track-card')).toHaveCount(3);
});

test('the recorded band plays its stems, changes passage on the bar line and keeps every section together', async ({ page }) => {
  await page.route('**/audio/band/manifest.json', (route) => route.fulfill({ json: manifest }));
  await page.route('**/audio/band/*.wav', (route) => route.fulfill({ body: stemWav, contentType: 'audio/wav' }));
  await page.goto('/');

  await page.getByRole('button', { name: '大乐队录音' }).click();
  await expect(page.locator('.track-card')).toHaveCount(6);
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true', { timeout: 20_000 });

  // Every section the band has on plays the passage it is on; the ones resting stay silent.
  const levels = await page.evaluate(() => window.__conductorDebug.session.state.levels);
  const expected = Object.entries(levels).filter(([, level]) => level > 0).map(([id, level]) => [id, `A:${level}`]).sort();
  expect(expected.length).toBeLessThan(6);
  expect((await playing(page)).map(({ sectionId, variant }) => [sectionId, variant]).sort()).toEqual(expected);

  // Everyone to the shout, on the next bar line, all on the same beat.
  await page.getByRole('button', { name: '全奏 SHOUT' }).click();
  await expect.poll(async () => (await playing(page)).filter(({ variant }) => variant === 'A:3').length, { timeout: 5000 }).toBe(6);
  const shout = await playing(page);
  const phases = shout.map(({ startAt, offset }) => offset - startAt);
  expect(Math.max(...phases) - Math.min(...phases)).toBeLessThan(0.005);
  const state = await page.evaluate(() => window.__conductorDebug.session.engines.recorded.debugSnapshot());
  expect(state.contextState).toBe('running');

  await page.getByRole('button', { name: '停止播放' }).click();
  await expect.poll(async () => (await playing(page)).length).toBe(0);
});
