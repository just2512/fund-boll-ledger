import { expect, test } from '@playwright/test';

function period(dif: number, dea: number, close: number, barCount: number) {
  const histogram = 2 * (dif - dea);
  return {
    period: 'daily', status: 'ready', dif, dea, difMinusDea: dif - dea, histogram, close, barCount,
    lastBarDate: '2026-12-05', provisional: false,
    historyTail: [{ date: '2026-12-05', close, dif, dea, histogram, provisional: false }],
  };
}

const SNAPSHOT = {
  schemaVersion: 1,
  mode: 'confirmed',
  asOf: '2026-12-05',
  generatedAt: '2026-12-06T00:00:00Z',
  adjustment: 'none',
  macdFormulaVersion: 'technical-formula-v1',
  emaSeedPolicy: 'first-close-seed',
  aggregationVersion: 'aggregation-v1',
  comparisonPolicyVersion: 'comparison-v2',
  sourceUniverseVersion: 'universe-v1',
  rows: [
    {
      code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      periods: {
        monthly: { ...period(0.02, 0.01, 4.0, 120), period: 'monthly' },
        weekly: { ...period(0.015, 0.008, 4.0, 160), period: 'weekly' },
        daily: { ...period(0.01, 0.005, 4.0, 200), period: 'daily' },
      }, fetchedAt: '2026-12-06T00:00:00Z', issues: [],
    },
    {
      code: '159915', name: '创业板ETF', exchange: 'SZ', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      periods: {
        monthly: { ...period(-0.02, -0.01, 2.0, 120), period: 'monthly' },
        weekly: { ...period(-0.015, -0.008, 2.0, 160), period: 'weekly' },
        daily: { ...period(-0.01, -0.005, 2.0, 200), period: 'daily' },
      }, fetchedAt: '2026-12-06T00:00:00Z', issues: [],
    },
  ],
};

async function openScanner(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
}

test('空配置阻止筛选，显示配置无效', async ({ page }) => {
  await openScanner(page);
  await expect(page.getByText(/配置无效/)).toBeVisible();
});

test('加载快照 + 月线宽松预设求值出 match 与 no_match', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'scan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：2 只 ETF/)).toBeVisible();
  await page.getByRole('button', { name: '月线宽松 60 预设' }).click();
  await expect(page.getByTestId('summary')).toContainText('匹配');
  await expect(page.getByTestId('results').getByText('沪深300ETF')).toBeVisible();
});

test('改条件只重求值，不触发行情请求', async ({ page }) => {
  let eastmoneyRequests = 0;
  await page.route('**/eastmoney/**', (route) => { eastmoneyRequests += 1; void route.abort(); });
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'scan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(SNAPSHOT)),
  });
  await page.getByRole('button', { name: '月线宽松 60 预设' }).click();
  const before = eastmoneyRequests;
  await page.getByTestId('rules-daily').getByRole('button', { name: '＋ 加规则' }).click();
  expect(eastmoneyRequests).toBe(before);
  expect(eastmoneyRequests).toBe(0);
});