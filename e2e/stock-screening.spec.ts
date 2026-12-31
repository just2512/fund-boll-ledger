import { expect, test } from '@playwright/test';

test('扫描页默认保持 ETF，可切换到股票筛选并显示未配置 loader 的明确提示', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();

  const assetSwitch = page.getByTestId('scanner-asset-switch');
  await expect(assetSwitch).toBeVisible();
  await expect(page.getByTestId('scanner-asset-etf')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('scanner-asset-stock')).toHaveAttribute('aria-selected', 'false');

  await page.getByTestId('scanner-asset-stock').click();
  const missing = page.getByTestId('stock-screening-loader-missing');
  await expect(missing).toBeVisible();
  await expect(missing).toContainText('未配置股票历史加载器');
  await expect(page.getByTestId('stock-screening-run')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '扫描结果' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '股票筛选' })).toBeVisible();

  await page.getByTestId('scanner-asset-etf').click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
  await expect(page.getByTestId('stock-screening-loader-missing')).toHaveCount(0);
});
