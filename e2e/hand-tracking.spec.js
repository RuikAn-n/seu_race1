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
