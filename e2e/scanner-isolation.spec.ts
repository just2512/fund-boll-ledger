import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

const EMPTY_SNAPSHOT = {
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
  rows: [],
};

async function readLedgerState(page: import('@playwright/test').Page) {
  return page.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const request = indexedDB.open('fund-boll-ledger', 2);
    request.onerror = () => reject(request.error ?? new Error('无法打开账本数据库'));
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('app-state', 'readonly').objectStore('app-state').get('main');
      read.onsuccess = () => {
        const value = read.result;
        db.close();
        resolve(value ?? { funds: [], trades: [], snapshots: [], schemaVersion: 1 });
      };
      read.onerror = () => {
        const error = read.error ?? new Error('无法读取账本主记录');
        db.close();
        reject(error);
      };
    };
  }));
}

async function openScanner(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
}

async function configureMonthlyDifPositive(page: import('@playwright/test').Page) {
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');
}

test('筛选配置保存在 app-meta，市场快照不进入账本或 JSON 备份', async ({ page }) => {
  // 先建立一条真实账本记录，确保备份页处于完整工作区状态。
  await page.goto('/');
  await page.getByRole('button', { name: '新增基金档案' }).first().click();
  await page.getByPlaceholder('例如：宽基 ETF').fill('隔离验收基金');
  await page.getByPlaceholder('例如：510300').fill('510300');
  await page.getByRole('button', { name: '保存档案' }).click();
  await expect(page.getByText('已保存基金档案')).toBeVisible();
  await expect(page.locator('.save-state.saved')).toBeVisible({ timeout: 10_000 });

  // 以真实账本主记录作为扫描隔离基线；后续筛选配置与快照加载不得改变它。
  const ledgerBeforeScanner = await readLedgerState(page);
  await openScanner(page);

  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'empty-confirmed-scan.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(EMPTY_SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：0 只 ETF/)).toBeVisible();

  // 使用面向用户的条件选择器配置月线 DIF 零轴条件；底层历史门槛不再作为编辑控件暴露。
  await configureMonthlyDifPositive(page);
  await page.waitForFunction(() => new Promise<boolean>((resolve) => {
    const request = indexedDB.open('fund-boll-ledger', 2);
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction('app-meta', 'readonly').objectStore('app-meta').get('etf-screener-filter-config');
      read.onsuccess = () => {
        const value = read.result as { monthly?: { enabled?: boolean; rules?: Array<{ left?: { metric?: string }; right?: { value?: number } }> } } | undefined;
        db.close();
        resolve(value?.monthly?.enabled === true && value.monthly.rules?.length === 1 && value.monthly.rules[0].left?.metric === 'dif' && value.monthly.rules[0].right?.value === 0);
      };
      read.onerror = () => { db.close(); resolve(false); };
    };
  }));

  // 页面重载后配置恢复，但仅存在于内存的市场快照不恢复。
  await page.reload();
  await openScanner(page);
  await expect(page.locator('.scanner-period-head input[type="checkbox"]').first()).toBeChecked();
  await expect(page.getByTestId('rules-monthly').getByLabel('MACD 筛选条件')).toHaveValue('dif-positive');
  await expect(page.getByRole('button', { name: '手动刷新扫描' })).toBeVisible();
  await expect(page.getByText('尚未扫描。点击“手动刷新扫描”获取当前 ETF 行情。')).toBeVisible();

  // 筛选配置和导入的市场快照均不得改变 Fund / Trade / Snapshot 账本主记录。
  await expect.poll(() => readLedgerState(page)).toEqual(ledgerBeforeScanner);

  // 导出的 AppData 仍只有既有账本四字段；扫描配置和市场指标快照不进入 JSON。
  await page.getByRole('button', { name: '历史与备份' }).click();
  await expect(page.getByRole('heading', { name: '历史与备份' })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出 JSON' })).toBeVisible();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 JSON' }).click();
  const backup = JSON.parse(readFileSync(await (await downloadPromise).path(), 'utf8'));

  expect(Object.keys(backup).sort()).toEqual(['funds', 'schemaVersion', 'snapshots', 'trades']);
  const serialized = JSON.stringify(backup);
  expect(serialized).not.toContain('etf-screener-filter-config');
  expect(serialized).not.toContain('historyTail');
  expect(serialized).not.toContain('comparisonPolicyVersion');
  expect(serialized).not.toContain('tolerance-v1');
  expect(backup).toEqual(ledgerBeforeScanner);
});
