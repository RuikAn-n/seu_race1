import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

/** Note-on messages (channel 1-16, note, velocity) of a format 0 SMF. */
const noteOns = (bytes) => {
  const length = ((bytes[18] << 24) | (bytes[19] << 16) | (bytes[20] << 8) | bytes[21]) >>> 0;
  const end = 22 + length;
  const found = [];
  let at = 22;
  while (at < end) {
    while (bytes[at++] & 0x80); // delta time
    const status = bytes[at];
    if (status === 0xff) {
      at += 3 + bytes[at + 2];
      continue;
    }
    const size = (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 2 : 3;
    if ((status & 0xf0) === 0x90 && bytes[at + 2] > 0) found.push([(status & 0x0f) + 1, bytes[at + 1], bytes[at + 2]]);
    at += size;
  }
  return found;
};

/** Program changes in a format 0 SMF. */
const programChanges = (bytes) => {
  const end = 22 + (((bytes[18] << 24) | (bytes[19] << 16) | (bytes[20] << 8) | bytes[21]) >>> 0);
  let count = 0;
  let at = 22;
  while (at < end) {
    while (bytes[at++] & 0x80); // delta time
    const status = bytes[at];
    if (status === 0xff) {
      at += 3 + bytes[at + 2];
      continue;
    }
    if ((status & 0xf0) === 0xc0) count += 1;
    at += (status & 0xf0) === 0xc0 || (status & 0xf0) === 0xd0 ? 2 : 3;
  }
  return count;
};

const stopAndDownload = async (page) => {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /停止并下载/ }).click();
  const file = await download;
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
};

test('a take on the audio loops downloads as a WAV of what was heard', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');
  await page.getByRole('button', { name: '录制 WAV' }).click();
  await expect(page.getByRole('button', { name: /停止并下载/ })).toBeVisible();
  await page.waitForTimeout(2500);

  const { name, bytes } = await stopAndDownload(page);
  expect(name).toMatch(/^模拟指挥-\d{8}-\d{6}\.wav$/);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('RIFF');
  const seconds = view.getUint32(40, true) / (view.getUint32(24, true) * view.getUint16(22, true) * 2);
  expect(seconds).toBeGreaterThan(1.8);
  expect(seconds).toBeLessThan(8);
  let peak = 0;
  for (let at = 44; at + 1 < bytes.length; at += 2) peak = Math.max(peak, Math.abs(view.getInt16(at, true)));
  expect(peak).toBeGreaterThan(100); // the loops are in it, not silence
  await expect(page.getByRole('button', { name: '录制 WAV' })).toBeVisible();
});

test('a take of the big band downloads as a MIDI file of what was sent to Logic, keyswitches included', async ({ page }) => {
  await page.addInitScript(() => {
    window.__sent = [];
    const output = { id: 'iac', name: 'IAC Driver Bus 1', state: 'connected', send(bytes) { window.__sent.push([...bytes]); } };
    navigator.requestMIDIAccess = async () => ({ outputs: new Map([[output.id, output]]) });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByRole('button', { name: '录制 MIDI' }).click();
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await page.waitForTimeout(3000);

  const { name, bytes } = await stopAndDownload(page);
  expect(name).toMatch(/^模拟指挥-\d{8}-\d{6}\.mid$/);
  expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('MThd');
  const notes = noteOns(bytes);
  expect(notes.length).toBeGreaterThan(10);

  // The keyswitches Logic received are in the file too, so it replays the same through the template.
  const winds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14];
  const isKeyswitch = ([channel, note]) => winds.includes(channel) && note < 34;
  const sent = await page.evaluate(() => window.__sent);
  const sentKeyswitches = sent.filter(([status, note, velocity]) => (status & 0xf0) === 0x90 && velocity > 0 && isFinite(note))
    .map(([status, note]) => [(status & 0x0f) + 1, note]).filter(isKeyswitch);
  expect(sentKeyswitches.length).toBeGreaterThan(0);
  expect(notes.filter(isKeyswitch).length).toBeGreaterThan(0);
  // Nothing was added that Logic did not get: no program changes.
  expect(sent.some(([status]) => (status & 0xf0) === 0xc0)).toBe(false);
  expect(programChanges(bytes)).toBe(0);
});

test('the sound source cannot be switched while a take is being recorded', async ({ page }) => {
  await page.addInitScript(() => {
    const output = { id: 'iac', name: 'IAC Driver Bus 1', state: 'connected', send() {} };
    navigator.requestMIDIAccess = async () => ({ outputs: new Map([[output.id, output]]) });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '录制 WAV' }).click();
  await expect(page.getByRole('button', { name: /停止并下载/ })).toBeVisible();
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.audio-notice')).toContainText('先停止录制');
  await expect(page.locator('.track-card')).toHaveCount(3);
});
