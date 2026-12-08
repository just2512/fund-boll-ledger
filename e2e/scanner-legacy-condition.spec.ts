import { expect, test } from '@playwright/test';

test('旧条件保留原规则，legacy 占位项不能覆盖新条件', async ({ page }) => {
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

  const monthlyRules = page.getByTestId('rules-monthly');
  const legacySelect = monthlyRules.getByLabel('MACD 筛选条件');
  await expect(legacySelect).toHaveValue('legacy');
  await expect(legacySelect.locator('option[value="legacy"]')).toBeEnabled();

  const snapshot = {
    schemaVersion: 1,
    mode: 'confirmed',
    asOf: '2026-12-07',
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
      instrumentStatus: 'active',
      periods: {
        monthly: {
          period: 'monthly', status: 'ready', dif: 0, dea: 0, difMinusDea: 0, histogram: 0,
          close: 4, barCount: 120, lastBarDate: '2026-12-07', provisional: false,
          historyTail: [{ date: '2026-12-07', close: 4, dif: 0, dea: 0, histogram: 0, provisional: false }],
        },
        weekly: {
          period: 'weekly', status: 'ready', dif: 0, dea: 0, difMinusDea: 0, histogram: 0,
          close: 4, barCount: 160, provisional: false, historyTail: [],
        },
        daily: {
          period: 'daily', status: 'ready', dif: 0, dea: 0, difMinusDea: 0, histogram: 0,
          close: 4, barCount: 160, provisional: false, historyTail: [],
        },
      },
      fetchedAt: '2026-12-08T00:00:00Z',
      issues: [],
    }],
  };

  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'legacy-rule.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(snapshot)),
  });
  await expect(page.getByTestId('summary')).toContainText('匹配');

  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  const selects = monthlyRules.getByLabel('MACD 筛选条件');
  await expect(selects).toHaveCount(2);
  await expect(selects.nth(1).locator('option[value="legacy"]')).toBeDisabled();

  await monthlyRules.getByRole('button', { name: '删除' }).last().click();
  await expect(monthlyRules.getByLabel('MACD 筛选条件')).toHaveValue('legacy');
  await expect(page.getByTestId('summary')).toContainText('匹配');
});
