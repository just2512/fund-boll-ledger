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

async function openScanner(page: import('@playwright/test').Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
}

test('筛选配置保存在 app-meta，市场快照不进入账本或 JSON 备份', async ({ page }) => {
  await openScanner(page);

  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'empty-confirmed-scan.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(EMPTY_SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：0 只 ETF/)).toBeVisible();

  // 预设将月线历史门槛设为 60；配置写入 app-meta 独立键。
  await page.getByRole('button', { name: '月线宽松 60 预设' }).click();
  const minBars = page.locator('.scanner-minbars-label input');
  await expect(minBars.first()).toHaveValue('60');

  // 页面重载后配置恢复，但仅存在于内存的市场快照不恢复。
  await page.reload();
  await openScanner(page);
  await expect(page.locator('.scanner-minbars-label input').first()).toHaveValue('60');
  await expect(page.getByText('尚未加载快照。用 scripts/etf-screener 生成 confirmed JSON 后在此加载。')).toBeVisible();

  // 导出的 AppData 仍只有既有账本四字段；扫描配置和市场指标快照不进入 JSON。
  await page.getByRole('button', { name: '历史与备份' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出 JSON' }).click();
  const backup = JSON.parse(readFileSync(await (await downloadPromise).path(), 'utf8'));

  expect(Object.keys(backup).sort()).toEqual(['funds', 'schemaVersion', 'snapshots', 'trades']);
  const serialized = JSON.stringify(backup);
  expect(serialized).not.toContain('etf-screener-filter-config');
  expect(serialized).not.toContain('historyTail');
  expect(serialized).not.toContain('comparisonPolicyVersion');
  expect(serialized).not.toContain('tolerance-v1');
});
