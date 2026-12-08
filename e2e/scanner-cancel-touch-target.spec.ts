import { expect, test } from '@playwright/test';

test('扫描取消按钮保持可触达的统一点击区域', async ({ page }) => {
  await page.route('**/api/qt/clist/get**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    await route.abort();
  });

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'ETF 扫描' })).toBeVisible();
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('fund-boll-ledger', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('app-meta', 'readwrite');
      tx.objectStore('app-meta').put({
        schemaVersion: 2,
        periodCombine: 'and',
        tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: 1e-4 },
        monthly: {
          enabled: true,
          minBars: 100,
          combine: 'and',
          rules: [{
            kind: 'compare',
            left: { kind: 'metric', metric: 'dif', lagBars: 0 },
            op: 'gte',
            right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
          }],
        },
        weekly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
        daily: { enabled: false, minBars: 160, combine: 'and', rules: [] },
      }, 'etf-screener-filter-config');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  });

  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
  await page.getByRole('button', { name: '手动刷新扫描' }).click();

  const cancel = page.getByRole('button', { name: '取消扫描' });
  await expect(cancel).toBeVisible();
  const bounds = await cancel.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(124);
  expect(bounds?.height).toBeGreaterThanOrEqual(44);

  await cancel.click();
  await expect(page.getByText('扫描已取消')).toBeVisible();
});
