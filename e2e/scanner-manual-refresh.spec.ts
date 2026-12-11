import { expect, test } from '@playwright/test';

function dailyKlines(count: number, lastDate: string): string[] {
  const rows: string[] = [];
  const cursor = new Date(`${lastDate}T00:00:00.000Z`);
  while (rows.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const date = cursor.toISOString().slice(0, 10);
      rows.push(`${date},4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0`);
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

test('空配置阻止手动刷新行情', async ({ page }) => {
  let universeRequests = 0;
  await page.route('**/api/qt/clist/get**', async (route) => {
    universeRequests += 1;
    await route.abort();
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByText(/配置无效/)).toBeVisible();

  const refresh = page.getByRole('button', { name: '手动刷新扫描' });
  await expect(refresh).toBeDisabled();
  expect(universeRequests).toBe(0);
});

test('手动刷新真实调用 ETF 池和同源日线，并隔离单只失败', async ({ page }) => {
  const tradingDate = '2026-12-07';
  const quoteTimestamp = String(Math.floor(Date.parse('2026-12-07T07:00:00.000Z') / 1000));

  await page.route('**/api/qt/clist/get**', async (route) => {
    await route.fulfill({
      json: {
        data: {
          total: 2,
          diff: [
            { f12: '510300', f13: 1, f14: '沪深300ETF' },
            { f12: '159915', f13: 0, f14: '创业板ETF' },
          ],
        },
      },
    });
  });

  await page.route('**/api/qt/stock/get**', async (route) => {
    const secid = new URL(route.request().url()).searchParams.get('secid') ?? '';
    if (secid.endsWith('159915')) {
      await route.fulfill({ status: 503, body: 'temporary quote failure' });
      return;
    }
    await route.fulfill({
      json: { data: { f57: '510300', f58: '沪深300ETF', f86: quoteTimestamp } },
    });
  });

  // The scanner now retries a failed Eastmoney item through the existing
  // Tencent/Baidu quote adapters. Keep this failure-isolation test deterministic
  // by making those providers fail for the same instrument as well.
  await page.route('**/qt.gtimg.cn/**', async (route) => {
    if (route.request().url().includes('159915')) {
      await route.fulfill({ status: 503, body: 'temporary Tencent quote failure' });
      return;
    }
    await route.continue();
  });
  await page.route('**/finance.pae.baidu.com/**', async (route) => {
    if (route.request().url().includes('159915')) {
      await route.fulfill({ status: 503, body: 'temporary Baidu quote failure' });
      return;
    }
    await route.continue();
  });
  await page.route('**/5LMDcjW6BwF3otqbppnN2DJv/finance.pae.baidu.com/**', async (route) => {
    if (route.request().url().includes('159915')) {
      await route.fulfill({ status: 503, body: 'temporary Baidu proxy quote failure' });
      return;
    }
    await route.continue();
  });

  await page.route('**/api/qt/stock/kline/get**', async (route) => {
    const end = new URL(route.request().url()).searchParams.get('end');
    // The first page has 120 historical bars. Subsequent earlier-page requests
    // return an empty page to model the actual end of available history.
    await route.fulfill({
      json: { data: { code: '510300', klines: end === '20500101' ? dailyKlines(120, tradingDate) : [] } },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '手动刷新扫描' }).click();

  await expect(page.getByText('扫描完成：2 只 ETF')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('results').getByText('沪深300ETF')).toBeVisible();
  await expect(page.getByTestId('results').getByText('创业板ETF')).toBeVisible();
  await expect(page.getByRole('region', { name: '扫描失败和数据异常标的' })).toContainText('现有多源回退失败');
  await expect(page.getByTestId('results')).toContainText('510300');
  await expect(page.getByTestId('results')).toContainText('159915');
});


test('取消手动刷新后显示取消状态并恢复刷新入口', async ({ page }) => {
  let releaseUniverse: () => void = () => undefined;
  const universeGate = new Promise<void>((resolve) => { releaseUniverse = resolve; });

  await page.route('**/api/qt/clist/get**', async (route) => {
    await universeGate;
    try {
      await route.fulfill({ json: { data: { total: 0, diff: [] } } });
    } catch {
      // The browser request is expected to have been aborted by the cancellation action.
    }
  });

  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'ETF 扫描' }).click();
    await configureMonthlyDifPositive(page);
    const universeRequest = page.waitForRequest((request) => request.url().includes('/api/qt/clist/get'));
    await page.getByRole('button', { name: '手动刷新扫描' }).click();
    await universeRequest;
    await page.getByRole('button', { name: '取消扫描' }).click();

    await expect(page.getByText('扫描已取消')).toBeVisible();
    await expect(page.getByRole('button', { name: '手动刷新扫描' })).toBeVisible();
  } finally {
    releaseUniverse();
  }
});


test('手动刷新失败时保留上次成功快照并标记过期，禁止继续加入基金', async ({ page }) => {
  let universeCalls = 0;
  const tradingDate = '2026-12-07';
  const quoteTimestamp = String(Math.floor(Date.parse('2026-12-07T07:00:00.000Z') / 1000));

  await page.route('**/api/qt/clist/get**', async (route) => {
    universeCalls += 1;
    if (universeCalls > 1) {
      await route.fulfill({ status: 503, body: 'temporary universe failure' });
      return;
    }
    await route.fulfill({
      json: {
        data: {
          total: 1,
          diff: [{ f12: '510300', f13: 1, f14: '沪深300ETF' }],
        },
      },
    });
  });
  await page.route('**/api/qt/stock/get**', async (route) => {
    await route.fulfill({
      json: { data: { f57: '510300', f58: '沪深300ETF', f86: quoteTimestamp } },
    });
  });
  await page.route('**/api/qt/stock/kline/get**', async (route) => {
    const end = new URL(route.request().url()).searchParams.get('end');
    // The first page has 120 historical bars. Subsequent earlier-page requests
    // return an empty page to model the actual end of available history.
    await route.fulfill({
      json: { data: { code: '510300', klines: end === '20500101' ? dailyKlines(120, tradingDate) : [] } },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '手动刷新扫描' }).click();
  await expect(page.getByText('扫描完成：1 只 ETF')).toBeVisible({ timeout: 15000 });

  const row = page.getByTestId('results');
  await expect(row.getByText('沪深300ETF')).toBeVisible();
  await expect(row.getByRole('button', { name: '加入' })).toBeEnabled();

  await page.getByRole('button', { name: '手动刷新扫描' }).click();
  await expect(page.getByTestId('scanner-stale')).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(/扫描失败：东方财富 ETF 列表 HTTP 503/)).toBeVisible();
  await expect(row.getByText('沪深300ETF')).toBeVisible();
  await expect(row.getByRole('button', { name: '数据过期' })).toBeDisabled();
});
