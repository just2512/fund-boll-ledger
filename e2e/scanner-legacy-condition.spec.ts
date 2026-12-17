import { expect, test, type Page } from '@playwright/test';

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

const UNMIGRATABLE_V1_CONFIG = {
  schemaVersion: 1,
  combine: 'and',
  tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: 1e-4 },
  monthly: {
    enabled: true,
    minBars: 100,
    rules: [{
      left: 'dif',
      op: 'gte',
      right: { kind: 'zero' },
    }],
  },
  weekly: { enabled: false, minBars: 160, rules: [] },
  // v1 规则右侧只能是 zero 或 metric；constant 无法迁移，整份配置必须保留原始数据等待人工处理。
  daily: {
    enabled: false,
    minBars: 160,
    rules: [{
      left: 'dif',
      op: 'gte',
      right: { kind: 'constant', value: 0 },
    }],
  },
};

const PROTECTION_TEXT = /损坏|迁移失败|无法迁移|需人工处理|不支持|无法读取|读取失败|加载失败|无法识别|配置保护|配置异常/;

async function seedLegacyFilterConfig(page: Page, config: unknown) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'ETF 扫描' })).toBeVisible();
  await page.evaluate(async (value) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('fund-boll-ledger', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('app-meta', 'readwrite');
        tx.objectStore('app-meta').put(value, 'etf-screener-filter-config');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, config);
}

async function readLegacyFilterConfig(page: Page): Promise<unknown> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('fund-boll-ledger', 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction('app-meta', 'readonly').objectStore('app-meta').get('etf-screener-filter-config');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  });
}

test('v1 无法迁移配置阻止自动保存与编辑覆盖，保留原始 IndexedDB 数据', async ({ page }) => {
  await seedLegacyFilterConfig(page, UNMIGRATABLE_V1_CONFIG);
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();

  // 迁移失败必须给出明确保护提示，而不是当作普通空配置静默继续。
  await expect(page.getByText(PROTECTION_TEXT).first()).toBeVisible();
  await page.waitForTimeout(250);
  expect(await readLegacyFilterConfig(page)).toEqual(UNMIGRATABLE_V1_CONFIG);

  // 尝试普通编辑路径：不得用默认空配置覆盖无法迁移的 v1 原始数据。
  const checkbox = page.locator('.scanner-period-head input[type="checkbox"]').first();
  if (await checkbox.count() > 0) await checkbox.click({ force: true }).catch(() => undefined);
  const addRule = page.getByTestId('rules-monthly').getByRole('button', { name: '＋ 加规则' });
  if (await addRule.count() > 0) await addRule.click({ force: true }).catch(() => undefined);
  await page.waitForTimeout(250);
  expect(await readLegacyFilterConfig(page)).toEqual(UNMIGRATABLE_V1_CONFIG);
});
