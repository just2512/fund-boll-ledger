import { expect, test } from '@playwright/test';

function dailyKlines(count: number, lastDate: string): string[] {
  const rows: string[] = [];
  const cursor = new Date(lastDate + 'T00:00:00.000Z');
  while (rows.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const date = cursor.toISOString().slice(0, 10);
      rows.push(date + ',4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0');
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return rows.reverse();
}

test('手动扫描结果保存到 app-meta，重开应用后恢复为过期只读快照', async ({ page }) => {
  const tradingDate = '2026-12-07';
  const quoteTimestamp = String(Math.floor(Date.parse(tradingDate + 'T07:00:00.000Z') / 1000));

  await page.route('**/api/qt/clist/get**', async (route) => {
    await route.fulfill({
      json: { data: { total: 1, diff: [{ f12: '510300', f13: 1, f14: '沪深300ETF' }] } },
    });
  });
  await page.route('**/api/qt/stock/get**', async (route) => {
    await route.fulfill({
      json: { data: { f57: '510300', f58: '沪深300ETF', f86: quoteTimestamp } },
    });
  });
  await page.route('**/api/qt/stock/kline/get**', async (route) => {
    const end = new URL(route.request().url()).searchParams.get('end');
    await route.fulfill({
      json: {
        data: {
          code: '510300',
          klines: end === '20500101' ? dailyKlines(120, tradingDate) : [],
        },
      },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await page.getByRole('button', { name: '月线宽松 60 预设' }).click();
  await expect(page.locator('.scanner-minbars-label input').first()).toHaveValue('60');
  await page.getByRole('button', { name: '手动刷新扫描' }).click();
  await expect(page.getByText('扫描完成：1 只 ETF')).toBeVisible({ timeout: 15_000 });

  const persisted = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('fund-boll-ledger', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('打开账本 IndexedDB 失败'));
      request.onblocked = () => reject(new Error('账本 IndexedDB 打开被阻塞'));
    });
    try {
      return await new Promise<any>((resolve, reject) => {
        const request = db.transaction('app-meta', 'readonly')
          .objectStore('app-meta')
          .get('etf-screener-last-successful-snapshot');
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error ?? new Error('读取 ETF 快照失败'));
      });
    } finally {
      db.close();
    }
  });
  expect(persisted).toMatchObject({
    schemaVersion: 1,
    mode: 'confirmed',
    adjustment: 'none',
    asOf: tradingDate,
    rows: [{ code: '510300', name: '沪深300ETF' }],
  });

  await page.reload();
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByTestId('scanner-stale')).toBeVisible();
  await expect(page.getByText(/已恢复上次扫描结果/)).toBeVisible();
  await expect(page.getByTestId('results').getByText('沪深300ETF')).toBeVisible();
  await expect(page.getByTestId('results').getByRole('button', { name: '数据过期' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '手动刷新扫描' })).toBeVisible();
});
