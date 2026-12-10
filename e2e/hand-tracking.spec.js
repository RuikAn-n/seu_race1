import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// Chromium's synthetic camera (a moving test pattern, no hands) lets us check
// that the model loads and inference runs inside the worker end-to-end.
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  },
  permissions: ['camera'],
});

test('hand tracking runs in a Web Worker against a live camera stream', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    const text = message.text();
    // MediaPipe logs this informational line at error level.
    if (text.includes('XNNPACK delegate')) return;
    if (message.type() === 'error' || text.includes('[HandTracker]')) errors.push(text);
  });

  await page.goto('/');
  await page.getByRole('button', { name: '启动摄像头' }).click();

  await expect(page.locator('.connection-state')).toHaveText('实时识别中', { timeout: 30_000 });
  await expect(page.locator('.readout-top-left')).toHaveAttribute('data-tracker-backend', 'worker');
  // Inference results flowing back produce a timing readout.
  await expect(page.locator('.readout-bottom-right .readout-label')).toContainText(/WORKER · \d+ MS/, {
    timeout: 15_000,
  });
  await expect(page.locator('.readout-top-right .readout-label')).toHaveText('HANDS 0/4');
  await expect(page.locator('.readout-top-right strong')).toHaveText('0 人');

  await page.getByRole('button', { name: '关闭摄像头' }).click();
  await expect(page.locator('.connection-state')).toHaveText('摄像头未连接');
  expect(errors).toEqual([]);
});

test('camera disconnection stops recognition and allows the camera to be started again', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  const start = page.getByRole('button', { name: '启动摄像头' });
  const status = page.locator('.connection-state');
  await start.click();
  await expect(status).toHaveText('实时识别中', { timeout: 25_000 });
  await page.getByRole('button', { name: '录制手势数据' }).click();
  await page.waitForFunction(() => window.__conductorDebug.session.tracker.recording?.length > 0);

  const video = page.locator('video');
  await video.evaluate((element) => {
    const [track] = element.srcObject.getVideoTracks();
    // The browser delivers this event when the device or permission is lost.
    track.stop();
    track.dispatchEvent(new Event('ended'));
  });
  await expect(status).toHaveText('摄像头已断开，请重新连接');
  await expect(video).toHaveJSProperty('srcObject', null);
  await expect(page.locator('.readout-bottom-right')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '保存手势数据', exact: true })).toBeVisible();
  await start.click();
  await expect(status).toHaveText('实时识别中');
});

test('closing the camera keeps a stopped gesture recording available after reopening', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const gestureUrls = new Set();
    const createUrl = URL.createObjectURL.bind(URL);
    const revokeUrl = URL.revokeObjectURL.bind(URL);
    window.__gestureDownloads = { created: 0, revoked: 0 };
    URL.createObjectURL = (blob) => {
      const url = createUrl(blob);
      if (blob.type === 'application/json') {
        gestureUrls.add(url);
        window.__gestureDownloads.created += 1;
      }
      return url;
    };
    URL.revokeObjectURL = (url) => {
      if (gestureUrls.delete(url)) window.__gestureDownloads.revoked += 1;
      revokeUrl(url);
    };
  });
  await page.goto('/');
  const start = page.getByRole('button', { name: '启动摄像头' });
  const status = page.locator('.connection-state');
  const record = page.getByRole('button', { name: '录制手势数据' });
  const save = page.getByRole('button', { name: '保存手势数据', exact: true });
  await start.click();
  await expect(status).toHaveText('实时识别中', { timeout: 25_000 });
  await record.click();
  await page.waitForFunction(() => window.__conductorDebug.session.tracker.recording?.length > 0);

  await page.getByRole('button', { name: '关闭摄像头' }).click();
  await expect(save).toBeVisible();
  const reopeningAt = await page.evaluate(() => performance.now());
  await start.click();
  await expect(status).toHaveText('实时识别中');
  await page.waitForFunction((since) => window.__conductorDebug.session.inferenceUiTick > since, reopeningAt);
  await expect(page.getByRole('button', { name: '停止并保存' })).toHaveCount(0);

  const download = page.waitForEvent('download');
  await save.click();
  const file = await download;
  const frames = JSON.parse(readFileSync(await file.path(), 'utf8'));
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.every(({ timestamp }) => timestamp < reopeningAt)).toBe(true);
  await expect(save).toBeEnabled();
  const retry = page.waitForEvent('download');
  await save.click();
  expect(JSON.parse(readFileSync(await (await retry).path(), 'utf8'))).toEqual(frames);
  expect(await page.evaluate(() => window.__gestureDownloads.created)).toBe(1);
  await page.getByRole('button', { name: '丢弃这段手势数据' }).click();
  expect(await page.evaluate(() => window.__gestureDownloads.revoked)).toBe(1);
  await expect(record).toBeVisible();
});

test('a connected camera can be closed while its model is still loading', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const tracker = window.__conductorDebug.session.tracker;
    tracker.init = () => new Promise((resolve) => { window.__modelReady = resolve; });
  });
  const start = page.getByRole('button', { name: '启动摄像头' });
  await start.click();
  await page.waitForFunction(() => typeof window.__modelReady === 'function');
  const video = page.locator('video');
  await expect(video).not.toHaveJSProperty('srcObject', null);
  const cancel = page.getByRole('button', { name: '取消摄像头启动' });
  await expect(cancel).toBeEnabled();
  await cancel.click();
  await expect(video).toHaveJSProperty('srcObject', null);
  await expect(page.locator('.connection-state')).toHaveText('摄像头未连接');
  await page.evaluate(() => window.__modelReady('worker'));
  await expect(start).toBeEnabled();
});

test('a long gesture capture stops automatically and leaves a download', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.getByRole('button', { name: '启动摄像头' }).click();
  await expect(page.locator('.connection-state')).toHaveText('实时识别中', { timeout: 25_000 });
  await page.clock.install();
  await page.getByRole('button', { name: '录制手势数据' }).click();
  await page.waitForFunction(() => window.__conductorDebug.session.tracker.recording?.length > 0);
  await page.clock.fastForward(60_000);
  await expect(page.getByText('已达到手势录制上限')).toBeVisible();
  await expect(page.getByRole('button', { name: '保存手势数据', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '停止并保存' })).toHaveCount(0);
});

test('a frame captured after the deadline cannot extend a recording while the timer is delayed', async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto('/');
  await page.getByRole('button', { name: '启动摄像头' }).click();
  await expect(page.locator('.connection-state')).toHaveText('实时识别中', { timeout: 25_000 });
  await page.getByRole('button', { name: '录制手势数据' }).click();
  const deadline = await page.evaluate(() => {
    const { tracker } = window.__conductorDebug.session;
    const startedAt = tracker.recordingStartedAt;
    const emit = (timestamp) => tracker.emit({ timestamp, landmarks: [], handedness: [] }, 1);
    emit(startedAt + 59_999);
    emit(startedAt + 60_000);
    emit(startedAt + 61_000);
    return startedAt + 60_000;
  });
  await expect(page.getByText('已达到手势录制上限')).toBeVisible();
  const saved = page.waitForEvent('download');
  await page.getByRole('button', { name: '保存手势数据', exact: true }).click();
  const frames = JSON.parse(readFileSync(await (await saved).path(), 'utf8'));
  expect(frames.some(({ timestamp }) => timestamp === deadline - 1)).toBe(true);
  expect(frames.every(({ timestamp }) => timestamp < deadline)).toBe(true);
});
