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

/**
 * Real alignment check: at constant tempo 1, a looping source started at
 * context time `startAt` from buffer `offset` plays position
 * (offset + t - startAt) mod loop. Two sources are in phase iff
 * (offset - startAt) mod loop is equal. Compared in samples.
 */
const readSourcePhases = (page) =>
  page.evaluate(() => {
    const { renderer, transport } = window.__conductorDebug.snapshot();
    const loop = renderer.loopSeconds;
    const anchor = (value) => ((value % loop) + loop) % loop;
    return {
      tempo: transport.tempo,
      sampleRate: renderer.sampleRate,
      loopSeconds: loop,
      sources: renderer.sources.map((source) => ({
        trackId: source.trackId,
        anchor: anchor(source.offset - source.startAt),
        loopEnd: source.loopEnd,
        bufferDuration: source.bufferDuration,
      })),
    };
  });

const maxAnchorSpreadSamples = ({ sources, sampleRate, loopSeconds }) => {
  const anchors = sources.map((source) => source.anchor);
  let spread = Math.max(...anchors) - Math.min(...anchors);
  spread = Math.min(spread, loopSeconds - spread); // circular distance
  return spread * sampleRate;
};

test('keeps every selected loop aligned when a track rejoins mid-play', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');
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

  const phases = await readSourcePhases(page);
  expect(phases.tempo).toBe(1);
  expect(phases.sources).toHaveLength(3);
  // The rejoined track must start within one sample of the running ones.
  // (Before the transport fix it was ~0.03 s ≈ 1300+ samples late.)
  expect(maxAnchorSpreadSamples(phases)).toBeLessThan(1);
});

test('turning the camera off mid-performance keeps the tempo; when stopped it resets', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');

  const tempoAfterCameraOff = () => page.evaluate(() => {
    const { session } = window.__conductorDebug;
    session.stopCamera();
    return session.transport.tempo;
  });

  await page.evaluate(() => window.__conductorDebug.session.setParam('tempo', 1.3, { force: true }));
  expect(await tempoAfterCameraOff()).toBeCloseTo(1.3, 5);

  // Stopping once the camera is off: the next performance starts at the written tempo.
  await page.evaluate(() => window.__conductorDebug.session.setParam('tempo', 1.3, { force: true }));
  const tempoAfterStop = await page.evaluate(() => {
    const { session } = window.__conductorDebug;
    session.stopPlayback(false);
    return session.transport.tempo;
  });
  expect(tempoAfterStop).toBeCloseTo(1, 5);
  expect(await tempoAfterCameraOff()).toBeCloseTo(1, 5);
});

test('loops are exactly 8 bars at 90 BPM', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '开始循环播放' }).click();
  await expect(page.locator('.mixer-panel')).toHaveAttribute('data-playing', 'true');

  const phases = await readSourcePhases(page);
  const barsSeconds = 8 * 4 * (60 / 90);
  expect(Math.abs(phases.loopSeconds - barsSeconds)).toBeLessThan(1e-9);
  for (const source of phases.sources) {
    // Decoded length may differ by resampling rounding only.
    expect(Math.abs(source.bufferDuration - barsSeconds)).toBeLessThan(2 / phases.sampleRate);
    expect(Math.abs(source.loopEnd - barsSeconds)).toBeLessThan(2 / phases.sampleRate);
  }
});
