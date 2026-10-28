import { expect, test } from '@playwright/test';

const readTransportState = (page) =>
  page.locator('.mixer-panel').evaluate((panel) => ({
    playing: panel.dataset.playing === 'true',
    position: Number(panel.dataset.transportPosition),
    activeTrackCount: Number(panel.dataset.activeTrackCount),
    pitchEngine: panel.dataset.pitchEngine,
    phases: [...panel.querySelectorAll('.track-card[aria-pressed="true"]')]
      .map((track) => Number(track.dataset.trackPhase)),
  }));

test('keeps every selected loop aligned when a track rejoins mid-play', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await page.waitForTimeout(900);

  const secondTrack = page.locator('.track-card').nth(1);
  await secondTrack.click();
  await page.waitForTimeout(180);
  await secondTrack.click();
  await page.waitForTimeout(800);

  const transportState = await readTransportState(page);
  const phaseSpread = Math.max(...transportState.phases) - Math.min(...transportState.phases);

  expect(transportState.playing).toBe(true);
  expect(transportState.activeTrackCount).toBe(3);
  expect(transportState.phases).toHaveLength(3);
  expect(phaseSpread).toBe(0);
  expect(transportState.position).toBeGreaterThan(0);
  expect(transportState.pitchEngine).toBe('soundtouch-audioworklet');
});
