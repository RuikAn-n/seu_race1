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

test.beforeEach(async ({ page }) => {
  await page.addInitScript(fakeMidi);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.track-card')).toHaveCount(6);
});

const keyButton = (page, name) => page.getByRole('group', { name: '调性' }).getByRole('button', { name: new RegExp(`^${name}`) });

test('the band changes key at the next phrase, and the chords are respelled', async ({ page }) => {
  await page.getByRole('checkbox', { name: '随机华彩' }).uncheck();
  test.setTimeout(60_000);
  const changes = page.locator('.changes');
  await expect(changes).toContainText('Bbmaj9');
  await expect(keyButton(page, 'D')).toHaveAttribute('aria-pressed', 'true');

  await page.evaluate(() => window.__conductorDebug.session.setParam('tempo', 1.6, { force: true }));
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await page.waitForTimeout(400);
  await keyButton(page, 'E♭').click();
  await expect(keyButton(page, 'E♭')).toContainText('下一乐句转调');
  // Still in D until the phrase comes.
  expect(await page.evaluate(() => window.__conductorDebug.snapshot().band.key)).toBe('D');

  await expect(page.locator('.lead-sheet[data-key="Eb"]')).toBeVisible({ timeout: 15_000 });
  await expect(keyButton(page, 'E♭')).toHaveAttribute('aria-pressed', 'true');
  await expect(changes).toContainText('Ebmaj9');
  await expect(changes).toContainText('Bmaj9');
  await expect(changes).not.toContainText('Dmaj9');
  await expect(page.locator('.scene-tab').first()).toContainText('E♭ 大调');

  // Back to the written key the same way.
  await keyButton(page, 'D').click();
  await expect(page.locator('.lead-sheet[data-key="D"]')).toBeVisible({ timeout: 15_000 });
  await expect(changes).toContainText('Dmaj9');
});

test('the key goes along into the cadenza, and cannot change under it', async ({ page }) => {
  test.setTimeout(90_000);
  await page.evaluate(() => window.__conductorDebug.session.setKey('Eb'));
  await page.getByRole('radio', { name: '萨克斯' }).click();
  await page.getByRole('switch', { name: /允许华彩/ }).click();
  await page.evaluate(() => window.__conductorDebug.session.setParam('tempo', 1.6, { force: true }));
  await page.getByRole('button', { name: '开始循环播放' }).click();

  await expect(page.locator('[data-cadenza-phase="playing"]')).toBeVisible({ timeout: 25_000 });
  expect(await page.evaluate(() => window.__conductorDebug.snapshot().band.key)).toBe('Eb');
  await expect(page.locator('.cadenza-score[data-transpose="1"] svg')).toBeVisible();
  await expect(page.locator('.cadenza-score')).toContainText('Fm9');
  await expect(keyButton(page, 'D')).toBeDisabled();

  // A key change asked for under the cadenza is not taken.
  await page.evaluate(() => window.__conductorDebug.session.setKey('D'));
  await page.waitForTimeout(3000);
  expect(await page.evaluate(() => window.__conductorDebug.snapshot().band.key)).toBe('Eb');

  // The sax plays a half step up: its notes on channel 1 include the lifted climax, A♭5.
  await expect(page.locator('.cadenza-result')).toBeVisible({ timeout: 40_000 });
  const altoNotes = await page.evaluate(() => window.__midiSent
    .filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90 && (bytes[0] & 15) === 0 && bytes[2] > 0)
    .map(({ bytes }) => bytes[1]));
  expect(altoNotes).toContain(80);
});
