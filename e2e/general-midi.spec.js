import { expect, test } from '@playwright/test';

/** One Web MIDI output with the given name, recording what it is sent. */
const fakeMidi = (name) => {
  window.__midiSent = [];
  const output = {
    id: 'out',
    name,
    state: 'connected',
    send: (bytes, timestamp) => window.__midiSent.push({ bytes: [...bytes], timestamp }),
  };
  navigator.requestMIDIAccess = async () => ({ outputs: new Map([[output.id, output]]) });
};

const programChanges = (page) => page.evaluate(() => window.__midiSent
  .filter(({ bytes }) => (bytes[0] & 0xf0) === 0xc0)
  .map(({ bytes }) => [(bytes[0] & 0x0f) + 1, bytes[1]]));

const WIND_CHANNELS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14];

test('a GM sound module gets its instruments set up, and never the Logic keyswitches', async ({ page }) => {
  await page.addInitScript(fakeMidi, 'VirtualMIDISynth #1');
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.getByLabel('GM 音源')).toBeChecked();

  await page.getByRole('button', { name: '开始循环播放' }).click();
  await page.waitForTimeout(3000);
  const programs = new Map(await programChanges(page));
  expect(programs.get(1)).toBe(65); // alto sax
  expect(programs.get(3)).toBe(66); // tenor sax
  expect(programs.get(6)).toBe(56); // trumpet
  expect(programs.get(11)).toBe(57); // trombone
  expect(programs.get(15)).toBe(0); // piano
  expect(programs.get(16)).toBe(32); // acoustic bass

  const sent = await page.evaluate(() => window.__midiSent);
  const noteOns = sent.filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90 && bytes[2] > 0);
  expect(noteOns.length).toBeGreaterThan(20);
  const keyswitches = noteOns.filter(({ bytes }) => WIND_CHANNELS.includes((bytes[0] & 0x0f) + 1) && bytes[1] < 34);
  expect(keyswitches).toEqual([]);
});

test('Logic through IAC gets no program changes until GM mode is switched on by hand', async ({ page }) => {
  await page.addInitScript(fakeMidi, 'IAC驱动程序 总线1');
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.getByLabel('GM 音源')).not.toBeChecked();
  await expect(page.getByLabel('延迟补偿（毫秒）')).toHaveCount(0);
  expect(await programChanges(page)).toEqual([]);

  await page.getByLabel('GM 音源').check();
  await expect.poll(async () => (await programChanges(page)).length).toBe(16);
});

test('the latency compensation is applied to the band and remembered', async ({ page }) => {
  await page.addInitScript(fakeMidi, 'VirtualMIDISynth #1');
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByLabel('延迟补偿（毫秒）').fill('200');
  await expect.poll(() => page.evaluate(() => window.__conductorDebug.session.engines.midi.outputLatency)).toBeCloseTo(0.2, 5);

  await page.reload();
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.getByLabel('延迟补偿（毫秒）')).toHaveValue('200');
  expect(await page.evaluate(() => window.__conductorDebug.session.engines.midi.outputLatency)).toBeCloseTo(0.2, 5);
});
