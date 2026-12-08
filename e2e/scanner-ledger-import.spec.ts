import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

function period(periodName: 'monthly' | 'weekly' | 'daily') {
  const point = {
    date: '2026-12-04',
    close: 4,
    dif: 0.01,
    dea: 0.005,
    histogram: 0.01,
    provisional: false,
  };
  return {
    period: periodName,
    status: 'ready',
    dif: point.dif,
    dea: point.dea,
    difMinusDea: point.dif - point.dea,
    histogram: point.histogram,
    close: point.close,
    barCount: 200,
    lastBarDate: point.date,
    provisional: false,
    historyTail: [point],
  };
}

const SNAPSHOT = {
  schemaVersion: 1,
  mode: 'confirmed',
  asOf: '2026-12-04',
  generatedAt: '2026-12-08T00:00:00Z',
  adjustment: 'none',
  macdFormulaVersion: 'technical-formula-v1',
  emaSeedPolicy: 'first-close-seed',
  aggregationVersion: 'aggregation-v1',
  comparisonPolicyVersion: 'comparison-v2',
  sourceUniverseVersion: 'universe-v1',
  rows: [{
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'unknown',
    periods: {
      monthly: period('monthly'),
      weekly: period('weekly'),
      daily: period('daily'),
    },
    historySource: '东方财富',
    quoteSource: '东方财富',
    quoteTime: '2026-12-04 15:00:00（北京时间）',
    tradingDate: '2026-12-04',
    fetchedAt: '2026-12-08T00:00:00Z',
    issues: [],
  }],
};

test('重复触发同一 ETF 入账只创建一条基金档案且不创建交易或快照', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.save-state.saved')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();

  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'single-etf.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：1 只 ETF/)).toBeVisible();

  const addButton = page.getByRole('row', { name: /510300.*沪深300ETF/ }).getByRole('button', { name: '加入' });
  await expect(addButton).toBeEnabled();

  // Dispatch two clicks in one browser task to exercise the stale-closure race.
  await addButton.evaluate((button) => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  await expect(page.locator('.fund-list-item', { hasText: '沪深300ETF' })).toHaveCount(1);
  await expect(page.locator('.save-state.saved')).toBeVisible({ timeout: 10_000 });

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '历史与备份' }).click();
  await page.getByRole('button', { name: '导出 JSON' }).click();
  const download = await downloadPromise;
  const backup = JSON.parse(readFileSync((await download.path())!, 'utf8'));

  expect(backup.funds).toHaveLength(1);
  expect(backup.funds[0]).toMatchObject({
    name: '沪深300ETF',
    code: '510300',
    market: '沪市',
    category: 'ETF',
    prices: {
      upper: '',
      middle: '',
      lower: '',
      previousClose: '',
      lastTradePrice: '',
      currentPrice: '',
    },
  });
  expect(backup.trades).toHaveLength(0);
  expect(backup.snapshots).toHaveLength(0);
});
