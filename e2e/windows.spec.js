import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { setup } from './gestures.js';

const win = (page) => page.getByRole('button', { name: 'Windows 大乐队' });
const start = (page) => page.getByRole('button', { name: '开始循环播放' });
const port = (page) => page.getByLabel('MIDI 输出端口');

test('driver is detected before IAC, compensation persists, GM export has programs and correct notes', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.sent = [];
    const make = (id, name) => ({
      id,
      name,
      state: 'connected',
      send: (bytes, t) => window.sent.push([id, ...bytes, t]),
    });
    const access = {
      outputs: new Map([
        ['a', make('a', 'IAC')],
        ['v', make('v', 'VirtualMIDISynth #1')],
      ]),
    };
    navigator.requestMIDIAccess = async () => access;
    window.fake = access;
  });
  await page.goto('/');
  await win(page).click();
  await expect(port(page)).toHaveValue('v');
  await page.getByLabel('延迟补偿').fill('30');
  await page.reload();
  await win(page).click();
  await expect(page.getByLabel('延迟补偿')).toHaveValue('30');
  await page.getByRole('button', { name: '全奏 SHOUT' }).click();
  await start(page).click();
  await expect
    .poll(
      () => page.evaluate(() => new Set(window.sent.filter((a) => a[1] >> 4 === 9).map((a) => a[1])).size),
      { timeout: 9000 },
    )
    .toBe(16);
  await page.getByRole('button', { name: '录制 MIDI' }).click();
  await expect(port(page)).toBeDisabled();
  await page.waitForTimeout(3100);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: /停止并下载/ }).click();
  const file = await pending;
  const data = readFileSync(await file.path());
  expect(data.toString('ascii', 0, 4)).toBe('MThd');
  const programs = [],
    notes = [];
  for (let i = 22; i < data.length; ) {
    while (data[i++] & 128);
    const status = data[i++];
    if (status === 255) {
      i++;
      const n = data[i++];
      i += n;
      continue;
    }
    const kind = status >> 4;
    if (kind === 12) programs[status & 15] = data[i];
    if (kind === 9 && data[i + 1]) notes.push([status & 15, data[i]]);
    i += kind === 12 || kind === 13 ? 1 : 2;
  }
  expect(programs).toEqual([65, 65, 66, 66, 67, 56, 56, 56, 56, 32, 57, 57, 57, 57, 0, 32]);
  expect(notes.length).toBeGreaterThan(20);
  expect(notes.some(([c, n]) => c === 15 && n < 46)).toBe(true);
  expect(notes.every(([c, n]) => (c === 15 ? n >= 28 : n >= 34))).toBe(true);
  expect(await page.evaluate(() => window.sent.every((m) => m[0] === 'v'))).toBe(true);
  await page.evaluate(() => {
    window.fake.outputs.get('v').state = 'disconnected';
    window.fake.outputs.delete('v');
    window.fake.onstatechange();
  });
  await expect(start(page)).toBeVisible();
  await port(page).selectOption('generaluser-local');
  await expect(port(page)).toHaveValue('generaluser-local');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(port(page)).toHaveValue('a');
  await expect(page.getByLabel('延迟补偿')).toHaveCount(0);
});

test('no permission: real SoundFont supports a second conductor, stop, restart and switch to stems', async ({
  page,
}) => {
  await page.addInitScript(setup);
  await page.goto('/');
  await page.evaluate(() => {
    navigator.requestMIDIAccess = async () => {
      throw Error('denied');
    };
  });
  await win(page).click();
  await expect(port(page)).toHaveValue('generaluser-local');
  await start(page).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-active-track-count', '6');
  await page.evaluate(() => {
    const main = [
      [0.25, 0.5, 'open', 'left'],
      [0.5, 0.5, 'fist', 'right'],
    ];
    window.__show(main, 600);
    window.__show([...main, [0.87, 0.4, 'two', 'right']], 1200);
  });
  await expect
    .poll(() => page.evaluate(() => window.__conductorDebug.snapshot().band.guest), { timeout: 5000 })
    .not.toBeNull();
  await page.getByRole('button', { name: '暂停循环播放' }).click();
  await start(page).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-active-track-count', '6');
  await page.getByRole('button', { name: '内置音轨' }).click();
  await expect(page.locator('.track-card')).toHaveCount(3);
});

test('missing bank can be retried without losing the original engine', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'requestMIDIAccess', { value: undefined }));
  await page.route('**/bank/*.sf2', (r) => r.abort(), { times: 1 });
  await page.goto('/');
  await win(page).click();
  await expect(page.locator('.audio-notice')).toContainText('本机音色加载失败');
  await expect(page.locator('.track-card')).toHaveCount(3);
  await win(page).click();
  await expect(port(page)).toHaveValue('generaluser-local');
});
