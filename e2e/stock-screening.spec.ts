import { expect, test } from '@playwright/test';

test('扫描页默认保持 ETF，可切换到已接入 loader 的股票筛选入口并切回', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();

  const assetSwitch = page.getByTestId('scanner-asset-switch');
  await expect(assetSwitch).toBeVisible();
  await expect(page.getByTestId('scanner-asset-etf')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('scanner-asset-stock')).toHaveAttribute('aria-selected', 'false');

  await page.getByTestId('scanner-asset-stock').click();
  await expect(page.getByTestId('stock-screening-panel')).toBeVisible();
  await expect(page.getByRole('heading', { name: '股票筛选', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '加载官方股票池' })).toBeVisible();
  await expect(page.getByLabel('股票代码列表')).toBeVisible();
  await expect(page.getByTestId('stock-screening-run')).toBeDisabled();
  await expect(page.getByTestId('stock-screening-loader-missing')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '扫描结果' })).toHaveCount(0);

  await page.getByTestId('scanner-asset-etf').click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
  await expect(page.getByTestId('stock-screening-panel')).toHaveCount(0);
});
