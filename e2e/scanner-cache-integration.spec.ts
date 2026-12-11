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

async function configureMonthlyDifPositive(page: import('@playwright/test').Page) {
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');
}

test('连续两次手动刷新通过生产调用链复用 IndexedDB ETF 历史缓存', async ({ page }) => {
  let quoteDate = '2026-12-07';
  const historyRequests: Array<{ beg: string | null; end: string | null; lmt: number; returned: number }> = [];
  // 2,400 weekday bars exercise the production 1,000-bar page boundary and
  // provide enough synthetic monthly depth to exercise the existing cache path.
  // This fixture is not a substitute for the separate real-market 100-month audit.
  const fullHistory = dailyKlines(2400, '2026-12-07');

  await page.route('**/api/qt/clist/get**', async (route) => {
    await route.fulfill({
      json: { data: { total: 1, diff: [{ f12: '510300', f13: 1, f14: '沪深300ETF' }] } },
    });
  });

  await page.route('**/api/qt/stock/get**', async (route) => {
    const timestamp = String(Math.floor(Date.parse(quoteDate + 'T07:00:00.000Z') / 1000));
    await route.fulfill({
      json: { data: { f57: '510300', f58: '沪深300ETF', f86: timestamp } },
    });
  });

  await page.route('**/api/qt/stock/kline/get**', async (route) => {
    const params = new URL(route.request().url()).searchParams;
    const beg = params.get('beg');
    const end = params.get('end');
    const lmt = Number(params.get('lmt'));
    let klines: string[];

    if (beg === '0') {
      const endDate = end === '20500101'
        ? '9999-12-31'
        : end && /^\\d{8}$/.test(end)
          ? `${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}`
          : '';
      klines = fullHistory.filter((line) => line.slice(0, 10) <= endDate).slice(-lmt);
    } else if (beg === '20261207') {
      klines = [
        '2026-12-07,4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0',
        '2026-12-08,4.51,4.56,4.61,4.49,1100,5016000,0,0,0,0',
      ];
    } else {
      throw new Error('Unexpected ETF history request: beg=' + beg + ' end=' + end);
    }

    historyRequests.push({ beg, end, lmt, returned: klines.length });
    await route.fulfill({
      json: { data: { code: '510300', klines } },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '手动刷新扫描' }).click();
  await expect(page.getByText('扫描完成：1 只 ETF')).toBeVisible({ timeout: 15_000 });
  // Three non-empty pages (1,000 + 1,000 + 400 bars), followed by the
  // empty terminal page. The scanner must not mistake a short page for EOF.
  expect(historyRequests).toHaveLength(4);
  expect(historyRequests.map((request) => request.beg)).toEqual(['0', '0', '0', '0']);
  expect(historyRequests.map((request) => request.returned)).toEqual([1000, 1000, 400, 0]);
  expect(historyRequests.map((request) => request.lmt)).toEqual([1000, 1000, 500, 100]);

  // Reload the app so the next run must read the durable cache from IndexedDB.
  quoteDate = '2026-12-08';
  await page.reload();
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByTestId('rules-monthly').getByLabel('MACD 筛选条件').last()).toHaveValue('dif-positive');
  await page.getByRole('button', { name: '手动刷新扫描' }).click();

  await expect(page.getByText('扫描完成：1 只 ETF')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/缓存命中 1、未命中 0/)).toBeVisible();
  expect(historyRequests).toHaveLength(5);
  expect(historyRequests[4]).toMatchObject({
    beg: '20261207',
    end: '20500101',
    returned: 2,
  });
  await expect(page.getByTestId('results')).toContainText('510300');
});
