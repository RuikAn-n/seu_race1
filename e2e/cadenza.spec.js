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
});

const PIANO = 15;
const pianoOns = (page) => page.evaluate((channel) => window.__midiSent
  .filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90 && (bytes[0] & 15) + 1 === channel).length, PIANO);

test('the piano cadenza comes in at the next chorus, shows its score, and plays to the end', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.track-card')).toHaveCount(6);

  const toggle = page.getByRole('switch', { name: /允许华彩/ });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  // The score is on the stand as soon as the cadenza is allowed.
  await expect(page.locator('.cadenza-score svg')).toBeVisible();
  for (const symbol of ['Dmaj9', 'Bm9', 'A7alt']) await expect(page.locator('.cadenza-score')).toContainText(symbol);

  // A quick tempo, so the next chorus is not far off.
  await page.evaluate(() => window.__conductorDebug.session.setParam('tempo', 1.6, { force: true }));
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.cadenza-status')).toContainText('小节进入华彩');

  await expect(page.locator('[data-cadenza-phase="playing"]')).toBeVisible({ timeout: 20_000 });
  await expect(toggle).toBeDisabled();
  await expect(page.locator('.scene-tab.is-cadenza')).toBeVisible();
  await expect(page.locator('.cadenza-score .abcjs-mm0.is-now').first()).toBeAttached();

  // No camera: the band follows the soloist by itself, down to the soloist's tempo.
  await page.waitForTimeout(3000);
  const tempo = await page.evaluate(() => window.__conductorDebug.snapshot().transport.tempo * 90);
  expect(tempo).toBeGreaterThan(70);
  expect(tempo).toBeLessThan(98);
  const early = await pianoOns(page);
  expect(early).toBeGreaterThan(10);

  // The soloist ignores cues: cutting the piano does nothing while it plays.
  await page.evaluate(() => window.__conductorDebug.session.setSectionLevel('piano', 0));
  await page.waitForTimeout(1500);
  expect(await pianoOns(page)).toBeGreaterThan(early);

  await expect(page.locator('.cadenza-result.is-demo')).toBeVisible({ timeout: 30_000 });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  const band = await page.evaluate(() => window.__conductorDebug.snapshot().band);
  expect(band.scene).not.toBe('C');
});

const ALTO = 1;
const altoOns = (page) => page.evaluate((channel) => window.__midiSent
  .filter(({ bytes }) => (bytes[0] & 0xf0) === 0x90 && (bytes[0] & 15) + 1 === channel && bytes[1] >= 56).length, ALTO);

test('the sax can take the cadenza instead: its own score, its own channel, and the saxes step out', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await expect(page.locator('.track-card')).toHaveCount(6);

  await page.getByRole('radio', { name: '萨克斯' }).click();
  await expect(page.getByRole('radio', { name: '萨克斯' })).toHaveAttribute('aria-checked', 'true');
  const toggle = page.getByRole('switch', { name: /允许华彩/ });
  await toggle.click();
  await expect(page.locator('.cadenza-score[data-cadenza="sax"] svg')).toBeVisible();
  for (const symbol of ['Em9', 'A13', 'B7alt']) await expect(page.locator('.cadenza-score')).toContainText(symbol);

  await page.evaluate(() => window.__conductorDebug.session.setParam('tempo', 1.6, { force: true }));
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.cadenza-status')).toContainText('萨克斯起速 76 BPM');
  await expect(page.locator('[data-cadenza-phase="playing"]')).toBeVisible({ timeout: 20_000 });
  // Nobody can change the soloist mid-cadenza.
  await expect(page.getByRole('radio', { name: '钢琴' })).toBeDisabled();
  await expect(page.locator('.scene-tab.is-cadenza')).toContainText('萨克斯独奏');
  const playing = await page.evaluate(() => window.__conductorDebug.snapshot());
  expect(playing.band.scene).toBe('S');
  expect(playing.cadenza.cadenza).toBe('sax');

  // The alto plays its line, and cutting the saxes does not stop it.
  await page.waitForTimeout(3000);
  const early = await altoOns(page);
  expect(early).toBeGreaterThan(0);
  await page.evaluate(() => window.__conductorDebug.session.setSectionLevel('saxes', 0));
  await page.waitForTimeout(2000);
  expect(await altoOns(page)).toBeGreaterThan(early);

  await expect(page.locator('.cadenza-result.is-demo')).toContainText('萨克斯', { timeout: 35_000 });
  const band = await page.evaluate(() => window.__conductorDebug.snapshot().band);
  expect(band.scene).not.toBe('S');
});

test('stopping during the wait keeps the cadenza armed, without starting it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByRole('switch', { name: /允许华彩/ }).click();
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: '停止播放' }).click();
  await page.waitForTimeout(300);
  await expect(page.locator('[data-cadenza-phase="armed"]')).toBeVisible();
  const snapshot = await page.evaluate(() => window.__conductorDebug.snapshot());
  expect(snapshot.band.scene).toBe('A');
  expect(snapshot.cadenza).toBeNull();
});

test('a conductor who rushes is told so every two bars, and the band never strays far from the piano', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Logic 大乐队 (MIDI)' }).click();
  await page.getByRole('switch', { name: /允许华彩/ }).click();
  await page.evaluate(() => {
    const { session } = window.__conductorDebug;
    // Pretend a conductor is there, so the cadenza is scored and not auto-followed.
    session.store.setState({ cameraState: 'ready' });
    session.setParam('tempo', 1.6, { force: true });
  });
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('[data-cadenza-phase="playing"]')).toBeVisible({ timeout: 20_000 });

  // The "conductor" keeps asking for 130 BPM, far faster than the soloist, and the
  // session is sampled meanwhile for how far apart band and piano are.
  const worst = await page.evaluate(async () => {
    const { session } = window.__conductorDebug;
    let worstDrift = 0;
    while (session.state.cadenzaPhase === 'playing') {
      session.setParam('tempo', 130 / 90);
      const { cadenzaBeat, cadenzaBandBeat } = session.state;
      if (cadenzaBeat > 0) worstDrift = Math.max(worstDrift, Math.abs(cadenzaBandBeat - cadenzaBeat));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return worstDrift;
  });
  expect(worst).toBeLessThan(0.5);

  await expect(page.locator('.cadenza-result')).toBeVisible();
  await expect(page.locator('.checkpoints li.is-rush')).toHaveCount(4);
  await expect(page.locator('.cadenza-result')).toContainText('一般的华彩');
});
