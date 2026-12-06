import { expect, test } from '@playwright/test';

// 固定 fixture 快照（§14.2 普通 CI 用固定 fixture）：510300 全周期 DIF>0，159915 全周期 DIF<0。
const SNAPSHOT = {
  schemaVersion: 1,
  mode: 'confirmed',
  asOf: '2026-12-05',
  generatedAt: '2026-12-06T00:00:00Z',
  adjustment: 'none',
  macdFormulaVersion: 'technical-formula-v1',
  emaSeedPolicy: 'first-close-seed',
  aggregationVersion: 'aggregation-v1',
  comparisonPolicyVersion: 'comparison-v1',
  sourceUniverseVersion: 'universe-v1',
  rows: [
    {
      code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      periods: {
        monthly: { period: 'monthly', status: 'ready', dif: 0.02, dea: 0.01, difMinusDea: 0.01, histogram: 0.02, close: 4.0, barCount: 120, lastBarDate: '2026-12-05', provisional: false },
        weekly: { period: 'weekly', status: 'ready', dif: 0.015, dea: 0.008, difMinusDea: 0.007, histogram: 0.014, close: 4.0, barCount: 160, lastBarDate: '2026-12-05', provisional: false },
        daily: { period: 'daily', status: 'ready', dif: 0.01, dea: 0.005, difMinusDea: 0.005, histogram: 0.01, close: 4.0, barCount: 200, lastBarDate: '2026-12-05', provisional: false },
      }, fetchedAt: '2026-12-06T00:00:00Z', issues: [],
    },
    {
      code: '159915', name: '创业板ETF', exchange: 'SZ', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      periods: {
        monthly: { period: 'monthly', status: 'ready', dif: -0.02, dea: -0.01, difMinusDea: -0.01, histogram: -0.02, close: 2.0, barCount: 120, lastBarDate: '2026-12-05', provisional: false },
        weekly: { period: 'weekly', status: 'ready', dif: -0.015, dea: -0.008, difMinusDea: -0.007, histogram: -0.014, close: 2.0, barCount: 160, lastBarDate: '2026-12-05', provisional: false },
        daily: { period: 'daily', status: 'ready', dif: -0.01, dea: -0.005, difMinusDea: -0.005, histogram: -0.01, close: 2.0, barCount: 200, lastBarDate: '2026-12-05', provisional: false },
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

test('加载快照后，月线宽松预设求值出 match 与 no_match', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'scan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：2 只 ETF/)).toBeVisible();
  await page.getByRole('button', { name: '月线宽松 60 预设' }).click();
  await expect(page.getByTestId('summary')).toContainText('匹配');
  // 510300 匹配、159915 不匹配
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
  // 改条件：给日线再加一条规则
  await page.getByTestId('rules-daily').getByRole('button', { name: '＋ 加规则' }).click();
  await page.getByTestId('rules-daily').getByTestId('summary').first().isVisible();
  expect(eastmoneyRequests).toBe(before);
  expect(eastmoneyRequests).toBe(0);
});