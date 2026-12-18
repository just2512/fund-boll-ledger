import { expect, test, type Page } from '@playwright/test';

function tailPoint(date: string, close: number, dif: number, dea: number, histogram: number) {
  return { date, close, dif, dea, histogram, provisional: false };
}

function period(periodKey: 'monthly' | 'weekly' | 'daily', dif: number, dea: number, histogram: number) {
  return {
    period: periodKey,
    status: 'ready',
    dif,
    dea,
    difMinusDea: Number((dif - dea).toFixed(4)),
    histogram,
    close: 4,
    barCount: 200,
    lastBarDate: '2026-12-05',
    provisional: false,
    source: 'eastmoney',
    historyTail: [
      tailPoint('2026-12-04', 4, dif, dea, histogram),
      tailPoint('2026-12-05', 4, dif, dea, histogram),
    ],
  };
}

const NARROW_SNAPSHOT = {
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
        monthly: period('monthly', 0.16, 0.09, 0.14),
        weekly: period('weekly', 0.23, 0.11, 0.24),
        daily: period('daily', 0.41, 0.27, 0.28),
      },
      fetchedAt: '2026-12-06T00:00:00Z',
      issues: [],
    },
    {
      code: '159915', name: '创业板ETF', exchange: 'SZ', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      periods: {
        monthly: period('monthly', -0.16, -0.09, -0.14),
        weekly: period('weekly', -0.23, -0.11, -0.24),
        daily: period('daily', -0.41, -0.27, -0.28),
      },
      fetchedAt: '2026-12-06T00:00:00Z',
      issues: [],
    },
  ],
};

async function openScanner(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
}

async function configureMonthlyDifPositive(page: Page) {
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');
}

async function expectNoPageHorizontalOverflow(page: Page, label: string) {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(dimensions.document, `${label} document.scrollWidth`).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.body, `${label} body.scrollWidth`).toBeLessThanOrEqual(dimensions.viewport + 1);
}

async function resultsScrollMetrics(page: Page) {
  const scroll = page.locator('.scanner-results .table-scroll').first();
  await expect(scroll).toBeVisible();
  return scroll.evaluate((element) => ({
    overflowX: getComputedStyle(element).overflowX,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
}

test('360、390、720 像素视口：页面无水平溢出、结果表格可横向滚动、展开详情不破坏布局', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'narrow-scan.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(NARROW_SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：2 只 ETF/)).toBeVisible();
  await configureMonthlyDifPositive(page);
  await expect(page.getByTestId('results')).toBeVisible();

  const row = page.getByTestId('results').locator('tbody tr').filter({ hasText: '510300' }).first();
  const toggle = row.getByRole('button', { name: /详情|展开/ })
    .or(row.locator('summary', { hasText: /详情|展开/ }))
    .first();
  let detailsExpanded = false;

  for (const viewport of [
    { width: 360, height: 780, label: '360px' },
    { width: 390, height: 844, label: '390px' },
    { width: 720, height: 900, label: '720px' },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
    await expectNoPageHorizontalOverflow(page, `${viewport.label} 折叠态`);

    const scroll = page.locator('.scanner-results .table-scroll').first();
    const before = await resultsScrollMetrics(page);
    expect(['auto', 'scroll'], `${viewport.label} table-scroll overflow-x`).toContain(before.overflowX);
    expect(before.scrollWidth, `${viewport.label} 结果表格需超出滚动容器`).toBeGreaterThan(before.clientWidth);
    const scrolledLeft = await scroll.evaluate((element) => {
      element.scrollLeft = 64;
      return element.scrollLeft;
    });
    expect(scrolledLeft, `${viewport.label} 结果表格可横向滚动`).toBeGreaterThan(0);
    await scroll.evaluate((element) => { element.scrollLeft = 0; });

    if (!detailsExpanded) {
      await expect(toggle).toBeVisible();
      await toggle.click();
      await expect(page.getByTestId('scanner-period-detail-monthly')).toBeVisible();
      const expanded = await toggle.getAttribute('aria-expanded');
      if (expanded !== null) expect(expanded).toBe('true');
      detailsExpanded = true;
    }

    await expect(page.getByTestId('scanner-period-detail-monthly')).toBeVisible();
    await expect(page.getByTestId('scanner-period-detail-weekly')).toBeVisible();
    await expect(page.getByTestId('scanner-period-detail-daily')).toBeVisible();
    await expectNoPageHorizontalOverflow(page, `${viewport.label} 展开详情`);

    const detailBox = await page.getByTestId('scanner-period-detail-monthly').boundingBox();
    expect(detailBox, `${viewport.label} 详情可见`).not.toBeNull();
    expect(detailBox!.height).toBeGreaterThan(0);
    expect(detailBox!.width).toBeGreaterThan(0);

    const after = await resultsScrollMetrics(page);
    expect(['auto', 'scroll'], `${viewport.label} 展开后 table-scroll overflow-x`).toContain(after.overflowX);
    expect(after.scrollWidth, `${viewport.label} 展开后仍由表格容器滚动`).toBeGreaterThan(after.clientWidth);
    const scrolledAfterExpand = await scroll.evaluate((element) => {
      element.scrollLeft = 48;
      return element.scrollLeft;
    });
    expect(scrolledAfterExpand, `${viewport.label} 展开后表格仍可横向滚动`).toBeGreaterThan(0);
    await scroll.evaluate((element) => { element.scrollLeft = 0; });
  }
});
