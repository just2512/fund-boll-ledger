import { expect, test, type Page } from '@playwright/test';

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

async function configureMonthlyDifPositive(page: import('@playwright/test').Page) {
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');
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
  await configureMonthlyDifPositive(page);
  await expect(page.getByTestId('summary')).toContainText('匹配');
  await expect(page.getByTestId('results').getByText('沪深300ETF')).toBeVisible();
});


test('柱体基本不变与连续 N 次条件以单个业务条件持久化', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').selectOption('histogram-unchanged');
  await monthlyRules.getByLabel('连续变化次数').selectOption('2');

  await expect(monthlyRules.getByLabel('MACD 筛选条件')).toHaveCount(1);
  await expect(monthlyRules.getByLabel('连续变化次数')).toHaveValue('2');

  await page.reload();
  await openScanner(page);
  await expect(page.getByTestId('rules-monthly').getByLabel('MACD 筛选条件')).toHaveValue('histogram-unchanged');
  await expect(page.getByTestId('rules-monthly').getByLabel('连续变化次数')).toHaveValue('2');
});

test('结果显示证券状态；UNKNOWN 不推断为在市', async ({ page }) => {
  const statusSnapshot = {
    ...SNAPSHOT,
    rows: SNAPSHOT.rows.map((row, index) => ({
      ...row,
      instrumentStatus: index === 0 ? 'unknown' : 'active',
      issues: index === 0 ? ['日线历史缺失'] : [],
    })),
  };
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'status.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(statusSnapshot)),
  });
  const rows = page.getByTestId('results').locator('tbody tr');
  await expect(rows.nth(0).getByTestId('instrument-status')).toHaveText('未知（待核验）');
  await expect(rows.nth(0).getByTestId('instrument-status')).toHaveAttribute('title', /UNKNOWN 不表示在市/);
  await expect(rows.nth(0).getByTestId('issue-reason')).toContainText('证券状态尚未核验');
  await expect(rows.nth(0).getByTestId('issue-reason')).toContainText('日线历史缺失');
  await expect(rows.nth(1).getByTestId('instrument-status')).toHaveText('在市');
});

test('手动核验两所官方 ETF 名单并与东方财富对照；结果不写入扫描池', async ({ page }) => {
  let providerRequestsInFlight = 0;
  let maxProviderRequestsInFlight = 0;
  const trackProviderRequest = async (fulfill: () => Promise<void>) => {
    providerRequestsInFlight += 1;
    maxProviderRequestsInFlight = Math.max(maxProviderRequestsInFlight, providerRequestsInFlight);
    try {
      // Exceed the shared scheduler's 150 ms start interval so a parallel
      // implementation would be observable as overlapping requests.
      await new Promise((resolve) => setTimeout(resolve, 250));
      await fulfill();
    } finally {
      providerRequestsInFlight -= 1;
    }
  };
  await page.route('https://push2.eastmoney.com/api/qt/clist/get**', async (route) => {
    await route.abort('failed');
  });
  await page.route('https://push2delay.eastmoney.com/api/qt/clist/get**', async (route) => {
    await trackProviderRequest(async () => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ data: { total: 2, diff: [
        { f12: '510300', f14: '沪深300ETF', f13: '1' },
        { f12: '513100', f14: '纳指ETF', f13: '1' },
      ] } }),
    }));
  });
  await page.route('https://query.sse.com.cn/commonSoaQuery.do**', async (route) => {
    await trackProviderRequest(async () => route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: 'jsonpCallback(' + JSON.stringify({ pageHelp: {
        pageNo: 1, pageSize: 25, pageCount: 1, total: 1,
        data: [{ fundCode: '510300', fundType: '00', fundAbbr: '沪深300ETF', secNameFull: '沪深300交易型开放式指数证券投资基金', listingDate: '20120405', subClass: '01' }],
      } }) + ');',
    }));
  });
  await page.route('https://fund.szse.cn/api/report/ShowReport/data**', async (route) => {
    await trackProviderRequest(async () => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ metadata: { pageno: 1, pagesize: 50, pagecount: 1, recordcount: 1, subname: '2026-12-09' }, data: [
        { sys_key: "<a href='https://fund.szse.cn/marketdata/trade/index.html?code=159915'><u>159915</u></a>", jjjcurl: "<a href='https://fund.szse.cn/disclosurelist/index.html?stock=159915'><u>创业板ETF</u></a>", jjlb: 'ETF', tzlb: '股票基金', ssrq: '2011-05-25' },
      ] }]),
    }));
  });
  await openScanner(page);
  await page.getByRole('button', { name: '核验交易所官方名单' }).click();
  const status = page.getByTestId('official-universe-status');
  await expect(status).toContainText('SSE 1 条');
  await expect(status).toContainText('SZSE 1 条');
  await expect(status).toContainText('东方财富 2 条');
  await expect(status).toContainText('共同代码 1');
  await expect(status).toContainText('官方独有 1');
  await expect(status).toContainText('东方财富独有 1');
  await expect(status).toContainText('未改变当前扫描池');
  const report = page.getByTestId('official-universe-diff');
  await expect(report).toContainText('159915 · 创业板ETF');
  await expect(report).toContainText('513100 · 纳指ETF');
  await expect(report).toContainText('官方名单整体抓取完成时间：');
  await expect(report).toContainText('SSE 请求开始时间：');
  await expect(report).toContainText('SSE 源端快照日期：未提供');
  await expect(report).toContainText('记录：1 条；分页：25 条/页 × 1 页');
  await expect(report).toContainText('SZSE 请求开始时间：');
  await expect(report).toContainText('SZSE 源端快照日期：2026-12-09');
  await expect(report).toContainText('记录：1 条；分页：50 条/页 × 1 页');
  await expect(report).toContainText('东方财富请求开始时间：');
  await expect(report).toContainText('东方财富抓取完成时间：');
  await expect(report).toContainText('东方财富源端快照日期：未提供');
  await expect(report).toContainText('记录：2 条；分页：100 条/页 × 1 页');
  await expect(report).toContainText('https://push2delay.eastmoney.com/api/qt/clist/get');
  await expect(page.getByTestId('summary')).toHaveCount(0);
  expect(maxProviderRequestsInFlight).toBe(1);
});

test('官方名单成功但 Eastmoney 两个 host 都失败时不生成部分对账报告且扫描池不变', async ({ page }) => {
  let primaryAttempts = 0;
  let mirrorAttempts = 0;
  await page.route('https://push2.eastmoney.com/api/qt/clist/get**', async (route) => {
    primaryAttempts += 1;
    await route.abort('failed');
  });
  await page.route('https://push2delay.eastmoney.com/api/qt/clist/get**', async (route) => {
    mirrorAttempts += 1;
    await route.abort('failed');
  });
  await page.route('https://query.sse.com.cn/commonSoaQuery.do**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: 'jsonpCallback(' + JSON.stringify({ pageHelp: {
        pageNo: 1, pageSize: 25, pageCount: 1, total: 1,
        data: [{ fundCode: '510300', fundType: '00', fundAbbr: '沪深300ETF', secNameFull: '沪深300交易型开放式指数证券投资基金', listingDate: '20120405', subClass: '01' }],
      } }) + ');',
    });
  });
  await page.route('https://fund.szse.cn/api/report/ShowReport/data**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ metadata: { pageno: 1, pagesize: 50, pagecount: 1, recordcount: 1, subname: '2026-12-09' }, data: [
        { sys_key: "<a href='https://fund.szse.cn/marketdata/trade/index.html?code=159915'><u>159915</u></a>", jjjcurl: "<a href='https://fund.szse.cn/disclosurelist/index.html?stock=159915'><u>创业板ETF</u></a>", jjlb: 'ETF', tzlb: '股票基金', ssrq: '2011-05-25' },
      ] }]),
    });
  });

  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'scan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：2 只 ETF/)).toBeVisible();

  const summary = page.getByTestId('summary');
  const rows = page.getByTestId('results').locator('tbody tr');
  await expect(summary).toBeVisible();
  const summaryBefore = await summary.innerText();
  const rowCountBefore = await rows.count();

  await page.getByRole('button', { name: '核验交易所官方名单' }).click();
  const status = page.getByTestId('official-universe-status');
  await expect(status).toContainText('官方名单 / 东方财富来源对照失败：');
  await expect(status).toContainText('push2delay.eastmoney.com');
  await expect(status).toContainText('当前扫描池未改变。');
  expect(primaryAttempts).toBeGreaterThan(0);
  expect(mirrorAttempts).toBeGreaterThan(0);

  await expect(page.getByTestId('official-universe-diff')).toHaveCount(0);
  expect(await summary.innerText()).toBe(summaryBefore);
  await expect(rows).toHaveCount(rowCountBefore);
});

test('修改已有筛选条件只重新求值，不触发行情请求', async ({ page }) => {
  let providerRequests = 0;
  for (const pattern of P4_PROVIDER_ROUTES) {
    await page.route(pattern, (route) => {
      providerRequests += 1;
      void route.abort();
    });
  }
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'scan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：2 只 ETF/)).toBeVisible();
  await configureMonthlyDifPositive(page);

  const rowFor = (code: string) => page.getByTestId('results').locator('tbody tr').filter({ hasText: code });
  await expect(rowFor('510300').locator('.scanner-verdict')).toHaveText('匹配');
  await expect(rowFor('159915').locator('.scanner-verdict')).toHaveText('不匹配');
  expect(providerRequests).toBe(0);

  const monthlyRule = page.getByTestId('rules-monthly').getByLabel('MACD 筛选条件').last();
  await monthlyRule.selectOption('dif-negative');
  await expect(rowFor('510300').locator('.scanner-verdict')).toHaveText('不匹配');
  await expect(rowFor('159915').locator('.scanner-verdict')).toHaveText('匹配');
  expect(providerRequests).toBe(0);

  // 单根 historyTail 不足时，柱体连续变化条件判为无法判断，而不是触发重新抓取。
  await monthlyRule.selectOption('histogram-rising');
  await expect(rowFor('510300').locator('.scanner-verdict')).toHaveText('无法判断');
  await expect(rowFor('159915').locator('.scanner-verdict')).toHaveText('无法判断');
  expect(providerRequests).toBe(0);

  await monthlyRule.selectOption('dif-positive');
  await expect(rowFor('510300').locator('.scanner-verdict')).toHaveText('匹配');
  expect(providerRequests).toBe(0);
});

const GROUP_SNAPSHOT = {
  ...SNAPSHOT,
  rows: [
    {
      code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      benchmark: { verification: 'verified', indexProvider: '中证指数', indexCode: '000300', indexName: '沪深300', indexMethodologyVersion: '2020-06', returnType: 'price_return', currency: 'CNY', fxHedged: false },
      periods: {
        monthly: { ...period(0.02, 0.01, 4.0, 120), period: 'monthly' },
        weekly: { ...period(0.015, 0.008, 4.0, 160), period: 'weekly' },
        daily: { ...period(0.01, 0.005, 4.0, 200), period: 'daily' },
      }, fetchedAt: '2026-12-06T00:00:00Z', issues: [],
    },
    {
      code: '510310', name: '沪深300ETF易方达', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      benchmark: { verification: 'verified', indexProvider: '中证指数', indexCode: '000300', indexName: '沪深300', indexMethodologyVersion: '2020-06', returnType: 'price_return', currency: 'CNY', fxHedged: false },
      periods: {
        monthly: { ...period(-0.01, -0.005, 4.0, 120), period: 'monthly' },
        weekly: { ...period(-0.008, -0.004, 4.0, 160), period: 'weekly' },
        daily: { ...period(-0.005, -0.0025, 4.0, 200), period: 'daily' },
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

test('按指数分组：同指数不同名称归同组，缺失基准进待核实', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'group.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(GROUP_SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：3 只 ETF/)).toBeVisible();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '按指数分组' }).click();
  await expect(page.getByTestId('grouped')).toBeVisible();
  // 同指数两只 ETF 归入同一组（组头显示指数名 / 指数代码）
  await expect(page.locator('.scanner-group', { hasText: '中证指数' })).toContainText('510300');
  await expect(page.locator('.scanner-group', { hasText: '中证指数' })).toContainText('510310');
  // 无基准的创业板 ETF 进入「指数信息待核实」
  await expect(page.locator('.scanner-group-unresolved')).toContainText('159915');
});
/** P5 分组视图完整性 E2E：分组键含方法版本、逐只产品属性、同组混显判定态、unresolved。 */

const GROUP_METHODOLOGY_SNAPSHOT = {
  ...SNAPSHOT,
  rows: [
    {
      code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      benchmark: { verification: 'verified', indexProvider: '中证指数', indexCode: '000300', indexName: '沪深300', indexMethodologyVersion: '2020-06', returnType: 'price_return', currency: 'CNY', fxHedged: false, strategyType: 'passive', replicationMethod: 'full' },
      periods: {
        monthly: { ...period(0.02, 0.01, 4.0, 120), period: 'monthly' },
        weekly: { ...period(0.015, 0.008, 4.0, 160), period: 'weekly' },
        daily: { ...period(0.01, 0.005, 4.0, 200), period: 'daily' },
      }, fetchedAt: '2026-12-06T00:00:00Z', issues: [],
    },
    {
      code: '510310', name: '沪深300ETF易方达', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      benchmark: { verification: 'verified', indexProvider: '中证指数', indexCode: '000300', indexName: '沪深300', indexMethodologyVersion: '2021-09', returnType: 'price_return', currency: 'CNY', fxHedged: false, strategyType: 'enhanced', replicationMethod: 'sampling' },
      periods: {
        monthly: { ...period(-0.01, -0.005, 4.0, 120), period: 'monthly' },
        weekly: { ...period(-0.008, -0.004, 4.0, 160), period: 'weekly' },
        daily: { ...period(-0.005, -0.0025, 4.0, 200), period: 'daily' },
      }, fetchedAt: '2026-12-06T00:00:00Z', issues: [],
    },
    {
      code: '510330', name: '沪深300ETF华夏', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      benchmark: { verification: 'verified', indexProvider: '中证指数', indexCode: '000300', indexName: '沪深300', indexMethodologyVersion: '2020-06', returnType: 'price_return', currency: 'CNY', fxHedged: false },
      periods: {
        monthly: { ...period(-0.005, -0.002, 4.0, 120), period: 'monthly' },
        weekly: { ...period(-0.004, -0.002, 4.0, 160), period: 'weekly' },
        daily: { ...period(-0.003, -0.001, 4.0, 200), period: 'daily' },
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

test('分组视图：方法版本不同必须拆成两个组', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'group-methodology.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(GROUP_METHODOLOGY_SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：4 只 ETF/)).toBeVisible();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '按指数分组' }).click();
  await expect(page.getByTestId('grouped')).toBeVisible();
  const groups = page.getByTestId('grouped').locator('section.scanner-group').filter({ has: page.locator('h3 small', { hasText: '方法版本' }) });
  await expect(groups).toHaveCount(2);
  // 同方法版本的 510300 与 510330 同组；不同版本的 510310 单独成组（React key 不得冲突）
  const groupA = page.getByTestId('grouped').locator('section.scanner-group').filter({ has: page.locator('h3 small', { hasText: '方法版本 2020-06' }) });
  const groupB = page.getByTestId('grouped').locator('section.scanner-group').filter({ has: page.locator('h3 small', { hasText: '方法版本 2021-09' }) });
  await expect(groupA).toContainText('510300');
  await expect(groupA).toContainText('510330');
  await expect(groupB).toContainText('510310');
  await expect(groupA).not.toContainText('510310');
});

test('分组视图：逐只展示策略类型与复制方式，缺失显示未核实', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'group-attributes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(GROUP_METHODOLOGY_SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：4 只 ETF/)).toBeVisible();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '按指数分组' }).click();
  await expect(page.getByTestId('grouped')).toBeVisible();
  // 产品属性逐只展示，不由组标题代替
  const groupA = page.getByTestId('grouped').locator('section.scanner-group').filter({ has: page.locator('h3 small', { hasText: '方法版本 2020-06' }) });
  const row300 = groupA.locator('tr', { hasText: '510300' });
  await expect(row300.getByTestId('grouped-strategy-type')).toHaveText('被动');
  await expect(row300.getByTestId('grouped-replication-method')).toHaveText('完全复制');
  // 缺失字段明确显示"未核实"，不推断为 passive / full
  const row330 = groupA.locator('tr', { hasText: '510330' });
  await expect(row330.getByTestId('grouped-strategy-type')).toHaveText('未核实');
  await expect(row330.getByTestId('grouped-replication-method')).toHaveText('未核实');
  // 策略 / 复制方式不同不拆组
  const groupB = page.getByTestId('grouped').locator('section.scanner-group').filter({ has: page.locator('h3 small', { hasText: '方法版本 2021-09' }) });
  await expect(groupB.locator('tr', { hasText: '510310' }).getByTestId('grouped-strategy-type')).toHaveText('增强');
  await expect(groupB.locator('tr', { hasText: '510310' }).getByTestId('grouped-replication-method')).toHaveText('抽样复制');
  // 平铺列表不新增产品属性列
  await page.getByRole('button', { name: '平铺列表' }).click();
  await expect(page.getByTestId('results')).toBeVisible();
  await expect(page.getByTestId('grouped-strategy-type')).toHaveCount(0);
});

test('分组视图：同组保留 match 与 no_match，且不受 overallFilter 影响', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'group-mixed.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(GROUP_METHODOLOGY_SNAPSHOT)),
  });
  await expect(page.getByText(/已加载快照：4 只 ETF/)).toBeVisible();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '按指数分组' }).click();
  await expect(page.getByTestId('grouped')).toBeVisible();
  // 用组标题唯一锚定该 section，避免父容器文本重复匹配
  const groupA = page.getByTestId('grouped').locator('section.scanner-group').filter({
    has: page.locator('h3 small', { hasText: '方法版本 2020-06' }),
  });
  // 510300 月线 DIF>0 判 match，510330 月线 DIF<0 判 no_match，同组内同时存在
  await expect(groupA.locator('.scanner-verdict-match')).toHaveCount(1);
  await expect(groupA.locator('.scanner-verdict-no_match')).toHaveCount(1);
  await expect(groupA.locator('.scanner-verdict-unjudgeable')).toHaveCount(0);
  // 切换 overallFilter 不减少分组内容
  await page.getByRole('button', { name: '匹配', exact: true }).click();
  await expect(page.getByTestId('grouped')).toBeVisible();
  await expect(groupA.locator('.scanner-verdict-no_match')).toHaveCount(1);
});

test('分组视图：未核验 benchmark 进入待核实区域', async ({ page }) => {
  await openScanner(page);
  const pending = {
    ...SNAPSHOT,
    rows: [
      {
        code: '510300', name: '沪深300ETF', exchange: 'SH', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
        benchmark: { verification: 'pending', indexProvider: '中证指数', indexCode: '000300', indexName: '沪深300' },
        periods: {
          monthly: { ...period(0.02, 0.01, 4.0, 120), period: 'monthly' },
          weekly: { ...period(0.015, 0.008, 4.0, 160), period: 'weekly' },
          daily: { ...period(0.01, 0.005, 4.0, 200), period: 'daily' },
        }, fetchedAt: '2026-12-06T00:00:00Z', issues: [],
      },
    ],
  };
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'group-pending.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pending)),
  });
  await expect(page.getByText(/已加载快照：1 只 ETF/)).toBeVisible();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '按指数分组' }).click();
  await expect(page.getByTestId('grouped')).toBeVisible();
  await expect(page.locator('.scanner-group-unresolved')).toContainText('510300');
  await expect(page.locator('.scanner-group-unresolved').getByTestId('grouped-strategy-type')).toHaveText('未核实');
  await expect(page.getByTestId('grouped').locator('section.scanner-group').filter({ has: page.locator('h3 small', { hasText: '方法版本' }) })).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// P4：配置保护 / 周期详情 / 简单条件语义 E2E 回归
// ---------------------------------------------------------------------------

/** 所有可能被“手动刷新扫描”等触发的行情与名单来源；筛选条件编辑不得命中其中任何一个。 */
const P4_PROVIDER_ROUTES = [
  '**/push2.eastmoney.com/**',
  '**/push2delay.eastmoney.com/**',
  '**/qt.gtimg.cn/**',
  '**/finance.pae.baidu.com/**',
  '**/sp0.baidu.com/**',
  '**/query.sse.com.cn/**',
  '**/fund.szse.cn/**',
  '**/api/qt/**',
  '**/eastmoney.com/**',
  '**/gtimg.cn/**',
];

const P4_TOLERANCE = { version: 'tolerance-v1', mode: 'relative-to-close', value: 1e-4 };

const P4_RULE_DIF_POSITIVE = {
  kind: 'compare',
  left: { kind: 'metric', metric: 'dif', lagBars: 0 },
  op: 'gt',
  right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
};

const P4_RULE_DIF_ABOVE_DEA = {
  kind: 'compare',
  left: { kind: 'metric', metric: 'dif', lagBars: 0 },
  op: 'gt',
  right: { kind: 'metric', metric: 'dea', lagBars: 0 },
};

/** 配置损坏 / 迁移失败 / 未知 schema 时必须出现的显式保护提示（不把损坏配置误当成普通空配置）。 */
const P4_PROTECTION_TEXT = /损坏|迁移失败|无法迁移|需人工处理|不支持|无法读取|读取失败|加载失败|无法识别|配置保护|配置异常/;

async function p4SeedFilterConfig(page: Page, config: unknown) {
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

async function p4ReadStoredConfig(page: Page): Promise<unknown> {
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

async function p4UploadSnapshot(page: Page, snapshot: unknown, count: number) {
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'p4-scan.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(snapshot)),
  });
  await expect(page.getByText(new RegExp(`已加载快照：${count} 只 ETF`))).toBeVisible();
}

async function p4ConfigureAllPeriodsDifPositive(page: Page) {
  const periods = ['monthly', 'weekly', 'daily'] as const;
  for (let index = 0; index < periods.length; index += 1) {
    await page.locator('.scanner-period-head input[type="checkbox"]').nth(index).check();
    const rules = page.getByTestId(`rules-${periods[index]}`);
    await rules.getByRole('button', { name: '＋ 加规则' }).click();
    await rules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');
  }
}

async function p4ExpandRowDetails(page: Page, code: string) {
  const row = page.getByTestId('results').locator('tbody tr').filter({ hasText: code }).first();
  const toggle = row.getByRole('button', { name: /详情|展开/ })
    .or(row.locator('summary', { hasText: /详情|展开/ }))
    .first();
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(page.getByTestId('scanner-period-detail-monthly')).toBeVisible();
  const expanded = await toggle.getAttribute('aria-expanded');
  if (expanded !== null) expect(expanded).toBe('true');
}

const P4_ROOT_OR_CONFIG = {
  schemaVersion: 2,
  periodCombine: 'or',
  tolerance: P4_TOLERANCE,
  monthly: { enabled: true, minBars: 100, combine: 'and', rules: [P4_RULE_DIF_POSITIVE] },
  weekly: { enabled: true, minBars: 160, combine: 'and', rules: [P4_RULE_DIF_ABOVE_DEA] },
  daily: { enabled: false, minBars: 160, combine: 'and', rules: [] },
};

const P4_PERIOD_OR_CONFIG = {
  schemaVersion: 2,
  periodCombine: 'and',
  tolerance: P4_TOLERANCE,
  monthly: { enabled: true, minBars: 100, combine: 'or', rules: [P4_RULE_DIF_POSITIVE, P4_RULE_DIF_ABOVE_DEA] },
  weekly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
  daily: { enabled: false, minBars: 160, combine: 'and', rules: [] },
};

test('旧 strategies 字段只读兼容：保留 MACD 结果、只在用户编辑后移除旧字段', async ({ page }) => {
  const legacyConfig = {
    schemaVersion: 2,
    periodCombine: 'and',
    tolerance: P4_TOLERANCE,
    monthly: { enabled: true, minBars: 35, combine: 'and', rules: [P4_RULE_DIF_POSITIVE] },
    weekly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
    daily: { enabled: false, minBars: 160, combine: 'and', rules: [] },
    strategies: ['sequoia-ma-volume', 'sequoia-turtle-trade'],
  };
  await p4SeedFilterConfig(page, legacyConfig);
  await openScanner(page);

  await expect(page.getByText(P4_PROTECTION_TEXT)).toHaveCount(0);
  await expect(page.getByTestId('scanner-strategies')).toHaveCount(0);
  const monthlyCheckbox = page.locator('.scanner-period-head input[type="checkbox"]').first();
  await expect(monthlyCheckbox).toBeEnabled();
  await expect(monthlyCheckbox).toBeChecked();
  expect(await p4ReadStoredConfig(page)).toEqual(legacyConfig);

  await p4UploadSnapshot(page, SNAPSHOT, 2);
  const summary = page.getByTestId('summary');
  await expect(summary).toContainText('总数 2');
  await expect(summary).toContainText('匹配 1');
  await expect(summary).toContainText('不匹配 1');

  const rows = page.getByTestId('results').locator('tbody tr');
  await expect(rows).toHaveCount(2);
  const matchedRow = rows.filter({ hasText: '510300' });
  await expect(matchedRow.locator('.scanner-verdict')).toHaveText('匹配');
  const rejectedRow = rows.filter({ hasText: '159915' });
  await expect(rejectedRow.locator('.scanner-verdict')).toHaveText('不匹配');
  expect(await p4ReadStoredConfig(page)).toEqual(legacyConfig);

  await monthlyCheckbox.uncheck();
  await expect.poll(async () => {
    const stored = await p4ReadStoredConfig(page) as Record<string, unknown> | undefined;
    return Boolean(stored) && stored?.schemaVersion === 2 && !('strategies' in stored);
  }).toBe(true);
});

test('仅有旧 strategies 字段时阻止匹配全部 ETF', async ({ page }) => {
  const legacyOnlyConfig = {
    schemaVersion: 2,
    periodCombine: 'and',
    tolerance: P4_TOLERANCE,
    monthly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
    weekly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
    daily: { enabled: false, minBars: 160, combine: 'and', rules: [] },
    strategies: ['sequoia-ma-volume', 'sequoia-turtle-trade'],
  };
  await p4SeedFilterConfig(page, legacyOnlyConfig);
  await openScanner(page);

  await expect(page.locator('.scanner-config-error')).toContainText('至少启用一个周期');
  await expect(page.getByRole('button', { name: '手动刷新扫描' })).toBeDisabled();
  expect(await p4ReadStoredConfig(page)).toEqual(legacyOnlyConfig);

  await p4UploadSnapshot(page, SNAPSHOT, 2);
  const rows = page.getByTestId('results').locator('tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.locator('.scanner-verdict')).toHaveText(['配置无效', '配置无效']);
  await expect(page.getByTestId('summary')).toContainText('匹配 0');
  await expect(page.getByTestId('summary')).toContainText('不匹配 0');
  expect(await p4ReadStoredConfig(page)).toEqual(legacyOnlyConfig);
});
for (const scenario of [
  { label: '根级 periodCombine=or', config: P4_ROOT_OR_CONFIG, monthlyRuleCount: 1 },
  { label: '周期级 monthly.combine=or', config: P4_PERIOD_OR_CONFIG, monthlyRuleCount: 2 },
]) {
  test(`v2 OR 配置（${scenario.label}）：确认前锁定且不写回，显式确认后才保存 AND`, async ({ page }) => {
    await p4SeedFilterConfig(page, scenario.config);
    await openScanner(page);

    const confirm = page.getByRole('button', { name: /确认.*AND/ });
    await expect(confirm).toBeVisible();
    const monthlyCheckbox = page.locator('.scanner-period-head input[type="checkbox"]').first();
    const monthlyRules = page.getByTestId('rules-monthly');
    const monthlySelect = monthlyRules.getByLabel('MACD 筛选条件').first();
    const addRule = monthlyRules.getByRole('button', { name: '＋ 加规则' });
    const refresh = page.getByRole('button', { name: '手动刷新扫描' });

    // 原始 OR 配置原样保留；确认前编辑、扫描、保存均锁定。
    await expect(monthlyCheckbox).toBeDisabled();
    await expect(monthlySelect).toBeDisabled();
    await expect(addRule).toBeDisabled();
    await expect(refresh).toBeDisabled();
    expect(await p4ReadStoredConfig(page)).toEqual(scenario.config);

    // 主动尝试修改周期 / 条件，不得覆盖原始配置。
    await monthlyCheckbox.click({ force: true }).catch(() => undefined);
    await addRule.click({ force: true }).catch(() => undefined);
    await monthlySelect.selectOption('dif-negative', { force: true }).catch(() => undefined);
    await page.waitForTimeout(250);
    expect(await p4ReadStoredConfig(page)).toEqual(scenario.config);
    await expect(monthlyRules.getByLabel('MACD 筛选条件')).toHaveCount(scenario.monthlyRuleCount);

    // 显式确认后一次性转换并持久化 AND，规则与容差不丢失。
    await confirm.click();
    const expectedAnd = {
      ...scenario.config,
      periodCombine: 'and',
      monthly: { ...scenario.config.monthly, combine: 'and' },
      weekly: { ...scenario.config.weekly, combine: 'and' },
      daily: { ...scenario.config.daily, combine: 'and' },
    };
    await expect.poll(async () => p4ReadStoredConfig(page)).toEqual(expectedAnd);
    await expect(monthlyCheckbox).toBeEnabled();
    await expect(monthlySelect).toBeEnabled();
    await expect(addRule).toBeEnabled();
    await expect(refresh).toBeEnabled();
  });
}

const P4_CORRUPT_V2_CONFIG = {
  schemaVersion: 2,
  periodCombine: 'and',
  tolerance: P4_TOLERANCE,
  monthly: {
    enabled: true,
    minBars: 100,
    combine: 'and',
    rules: [{
      kind: 'compare',
      left: { kind: 'metric', metric: 'dif', lagBars: 0 },
      op: 'not-an-op',
      right: { kind: 'constant', value: 0, unit: 'canonical-price-difference' },
    }],
  },
  weekly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
  daily: { enabled: false, minBars: 160, combine: 'and', rules: [] },
};

const P4_UNKNOWN_SCHEMA_CONFIG = {
  schemaVersion: 99,
  periodCombine: 'and',
  tolerance: P4_TOLERANCE,
  monthly: { enabled: true, minBars: 100, combine: 'and', rules: [P4_RULE_DIF_POSITIVE] },
  weekly: { enabled: false, minBars: 160, combine: 'and', rules: [] },
  daily: { enabled: false, minBars: 160, combine: 'and', rules: [] },
};

for (const scenario of [
  { label: 'v2 损坏规则', config: P4_CORRUPT_V2_CONFIG },
  { label: '未知 schemaVersion', config: P4_UNKNOWN_SCHEMA_CONFIG },
]) {
  test(`配置保护（${scenario.label}）：阻止自动保存与编辑覆盖，保留原始 IndexedDB`, async ({ page }) => {
    await p4SeedFilterConfig(page, scenario.config);
    await openScanner(page);

    await expect(page.getByText(P4_PROTECTION_TEXT).first()).toBeVisible();
    await page.waitForTimeout(250);
    expect(await p4ReadStoredConfig(page)).toEqual(scenario.config);

    // 尝试走普通编辑路径，保护状态不得把原始损坏数据覆盖成空配置或 AND 配置。
    const checkbox = page.locator('.scanner-period-head input[type="checkbox"]').first();
    if (await checkbox.count() > 0) await checkbox.click({ force: true }).catch(() => undefined);
    const addRule = page.getByTestId('rules-monthly').getByRole('button', { name: '＋ 加规则' });
    if (await addRule.count() > 0) await addRule.click({ force: true }).catch(() => undefined);
    await page.waitForTimeout(250);
    expect(await p4ReadStoredConfig(page)).toEqual(scenario.config);
  });
}

test('损坏配置只有在显式清空配置后才允许被替换', async ({ page }) => {
  await p4SeedFilterConfig(page, P4_CORRUPT_V2_CONFIG);
  await openScanner(page);

  await expect(page.getByText(P4_PROTECTION_TEXT).first()).toBeVisible();
  const checkbox = page.locator('.scanner-period-head input[type="checkbox"]').first();
  if (await checkbox.count() > 0) await checkbox.click({ force: true }).catch(() => undefined);
  await page.waitForTimeout(200);
  expect(await p4ReadStoredConfig(page)).toEqual(P4_CORRUPT_V2_CONFIG);

  // 只有明确点击“清空配置”才重置为干净的 v2 空配置。
  await page.getByRole('button', { name: /清空配置/ }).click();
  await expect.poll(async () => {
    const stored = await p4ReadStoredConfig(page) as Record<string, any> | undefined;
    return Boolean(stored)
      && stored?.schemaVersion === 2
      && stored?.periodCombine === 'and'
      && ['monthly', 'weekly', 'daily'].every((period) =>
        stored?.[period]?.enabled === false
        && stored?.[period]?.combine === 'and'
        && Array.isArray(stored?.[period]?.rules)
        && stored[period].rules.length === 0);
  }).toBe(true);

  // 清空后原始损坏配置已被替换，普通编辑可正常保存。
  await expect(checkbox).toBeEnabled();
  await checkbox.check();
  await expect.poll(async () => {
    const stored = await p4ReadStoredConfig(page) as Record<string, any> | undefined;
    return stored?.monthly?.enabled === true;
  }).toBe(true);
});

function p4Tail(date: string, close: number, dif: number, dea: number, histogram: number) {
  return { date, close, dif, dea, histogram, provisional: false };
}

function p4Period(period: 'monthly' | 'weekly' | 'daily', value: Record<string, unknown>) {
  return { period, status: 'ready', barCount: 0, provisional: false, historyTail: [], ...value };
}

const P4_DETAIL_SNAPSHOT = {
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
        monthly: p4Period('monthly', {
          dif: 0.16, dea: 0.09, difMinusDea: 0.07, histogram: 0.14, close: 4.32,
          barCount: 120, lastBarDate: '2026-11-30', source: 'eastmoney',
          historyTail: [
            p4Tail('2026-10-31', 4.31, 0.14, 0.08, 0.12),
            p4Tail('2026-11-30', 4.32, 0.16, 0.09, 0.14),
          ],
        }),
        weekly: p4Period('weekly', {
          dif: 0.23, dea: 0.11, difMinusDea: 0.12, histogram: 0.24, close: 3.21,
          barCount: 165, lastBarDate: '2026-12-04', source: 'tencent',
          historyTail: [
            p4Tail('2026-11-27', 3.19, 0.17, 0.09, 0.16),
            p4Tail('2026-12-04', 3.21, 0.23, 0.11, 0.24),
          ],
        }),
        daily: p4Period('daily', {
          dif: 0.41, dea: 0.27, difMinusDea: 0.14, histogram: 0.28, close: 2.34,
          barCount: 210, lastBarDate: '2026-12-05', source: 'baostock',
          historyTail: [
            p4Tail('2026-12-04', 2.33, 0.37, 0.26, 0.22),
            p4Tail('2026-12-05', 2.34, 0.41, 0.27, 0.28),
          ],
        }),
      },
      fetchedAt: '2026-12-06T00:00:00Z',
      issues: [],
    },
    {
      code: '159915', name: '创业板ETF', exchange: 'SZ', assetClass: 'stock', marketScope: 'domestic', instrumentStatus: 'active',
      periods: {
        monthly: p4Period('monthly', {
          status: 'insufficient_history', barCount: 20, lastBarDate: '2026-11-30', source: 'eastmoney',
          reason: '月线历史不足：需要 100 根，实际 20 根',
        }),
        weekly: p4Period('weekly', {
          status: 'insufficient_history', barCount: 40, lastBarDate: '2026-12-04', source: 'tencent',
          reason: '周线历史不足：需要 160 根，实际 40 根',
        }),
        daily: p4Period('daily', {
          status: 'data_error', barCount: 0, source: 'baostock',
          reason: '日线数据获取失败：源端无响应',
        }),
      },
      fetchedAt: '2026-12-06T00:00:00Z',
      issues: [],
    },
  ],
};

test('周期详情覆盖月/周/日：原始 histogram、DIF−DEA、H/2、historyTail、barCount、minBars、lastBarDate、来源', async ({ page }) => {
  await openScanner(page);
  await p4UploadSnapshot(page, P4_DETAIL_SNAPSHOT, 2);
  await p4ConfigureAllPeriodsDifPositive(page);
  await p4ExpandRowDetails(page, '510300');

  const periodExpectations: Record<'monthly' | 'weekly' | 'daily', string[]> = {
    // DIF、DEA、原始 histogram（2×DIF-DEA）、H/2（=DIF-DEA）、barCount、minBars、lastBarDate、来源
    monthly: ['0.16', '0.09', '0.14', '0.07', '120', '100', '2026-11-30', 'eastmoney'],
    weekly: ['0.23', '0.11', '0.24', '0.12', '165', '160', '2026-12-04', 'tencent'],
    daily: ['0.41', '0.27', '0.28', '0.14', '210', '160', '2026-12-05', 'baostock'],
  };
  const tailExpectations: Record<'monthly' | 'weekly' | 'daily', string[]> = {
    monthly: ['2026-10-31', '2026-11-30', '4.31', '4.32', '0.12', '0.14'],
    weekly: ['2026-11-27', '2026-12-04', '3.19', '3.21', '0.16', '0.24'],
    daily: ['2026-12-04', '2026-12-05', '2.33', '2.34', '0.22', '0.28'],
  };

  for (const period of ['monthly', 'weekly', 'daily'] as const) {
    const detail = page.getByTestId(`scanner-period-detail-${period}`);
    await expect(detail).toBeVisible();
    await expect(detail, `${period} 需展示 H/2`).toContainText(/H\s*\/\s*2/);
    await expect(detail, `${period} 需展示 DIF−DEA`).toContainText(/DIF\s*[-−–－]\s*DEA/);
    for (const token of periodExpectations[period]) {
      await expect(detail, `${period} 缺少 ${token}`).toContainText(token);
    }

    const tail = page.getByTestId(`scanner-history-tail-${period}`);
    await expect(tail).toBeVisible();
    await expect(tail, `${period} historyTail 需展示 H/2`).toContainText(/H\s*\/\s*2/);
    for (const token of tailExpectations[period]) {
      await expect(tail, `${period} historyTail 缺少 ${token}`).toContainText(token);
    }
  }
});

test('周期详情展示月/周/日 reason 与历史不足信息', async ({ page }) => {
  await openScanner(page);
  await p4UploadSnapshot(page, P4_DETAIL_SNAPSHOT, 2);
  await p4ConfigureAllPeriodsDifPositive(page);
  await p4ExpandRowDetails(page, '159915');

  const monthly = page.getByTestId('scanner-period-detail-monthly');
  await expect(monthly).toContainText('月线历史不足：需要 100 根，实际 20 根');
  await expect(monthly).toContainText('eastmoney');

  const weekly = page.getByTestId('scanner-period-detail-weekly');
  await expect(weekly).toContainText('周线历史不足：需要 160 根，实际 40 根');
  await expect(weekly).toContainText('40');
  await expect(weekly).toContainText('2026-12-04');
  await expect(weekly).toContainText('tencent');

  const daily = page.getByTestId('scanner-period-detail-daily');
  await expect(daily).toContainText('日线数据获取失败：源端无响应');
  await expect(daily).toContainText('baostock');
});

function p4ConditionRow(code: string, name: string, tail: ReturnType<typeof p4Tail>[]) {
  const last = tail[tail.length - 1];
  const latestPeriod = (period: 'monthly' | 'weekly' | 'daily', historyTail: ReturnType<typeof p4Tail>[]) => p4Period(period, {
    dif: last.dif,
    dea: last.dea,
    difMinusDea: Number((last.histogram / 2).toFixed(4)),
    histogram: last.histogram,
    close: last.close,
    barCount: 200,
    lastBarDate: last.date,
    historyTail,
  });
  return {
    code,
    name,
    exchange: code.startsWith('5') ? 'SH' : 'SZ',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    periods: {
      monthly: latestPeriod('monthly', [last]),
      weekly: latestPeriod('weekly', [last]),
      daily: latestPeriod('daily', tail),
    },
    fetchedAt: '2026-12-06T00:00:00Z',
    issues: [],
  };
}

const P4_CONDITION_SNAPSHOT = {
  ...P4_DETAIL_SNAPSHOT,
  rows: [
    // 本根金叉：DIF 由 -0.2 上穿 DEA 0；柱体 -0.4 → 0.6（数值上升、绝对长度扩张）。
    p4ConditionRow('510300', '金叉标的', [
      p4Tail('2026-12-04', 4, -0.2, 0, -0.4),
      p4Tail('2026-12-05', 4, 0.3, 0, 0.6),
    ]),
    // 本根死叉：DIF 由 0.3 下穿 DEA 0；柱体 0.6 → -0.4（数值下降、绝对长度收缩）。
    p4ConditionRow('159915', '死叉标的', [
      p4Tail('2026-12-04', 4, 0.3, 0, 0.6),
      p4Tail('2026-12-05', 4, -0.2, 0, -0.4),
    ]),
    // 柱体 -0.8 → -0.5：数值上升，但绝对长度 0.8 → 0.5 收缩；无交叉。
    p4ConditionRow('510500', '负值柱体数值上升', [
      p4Tail('2026-12-04', 4, -0.4, 0, -0.8),
      p4Tail('2026-12-05', 4, -0.25, 0, -0.5),
    ]),
    // 柱体 0.5 → 0.8：数值上升且绝对长度扩张；无交叉。
    p4ConditionRow('512100', '正值柱体扩张', [
      p4Tail('2026-12-04', 4, 0.25, 0, 0.5),
      p4Tail('2026-12-05', 4, 0.4, 0, 0.8),
    ]),
    // 前一根金叉已过，本根未交叉：金叉只判断最新一根，不得判成“近期曾发生”。
    p4ConditionRow('513100', '历史金叉非本根', [
      p4Tail('2026-12-03', 4, -0.2, 0, -0.4),
      p4Tail('2026-12-04', 4, 0.3, 0, 0.6),
      p4Tail('2026-12-05', 4, 0.4, 0, 0.8),
    ]),
    // DIF 上穿零轴（-0.1 → 0.2）但始终在 DEA 上方（DEA -0.5 → 0）：不是金叉。
    p4ConditionRow('588000', 'DIF上穿零轴但未上穿DEA', [
      p4Tail('2026-12-04', 4, -0.1, -0.5, 0.8),
      p4Tail('2026-12-05', 4, 0.2, 0, 0.4),
    ]),
  ],
};

test('简单条件语义：金叉/死叉、柱体数值变化与绝对长度变化不混淆', async ({ page }) => {
  await openScanner(page);
  await p4UploadSnapshot(page, P4_CONDITION_SNAPSHOT, 6);

  await page.locator('.scanner-period-head input[type="checkbox"]').nth(2).check();
  const dailyRules = page.getByTestId('rules-daily');
  await dailyRules.getByRole('button', { name: '＋ 加规则' }).click();
  const select = dailyRules.getByLabel('MACD 筛选条件').last();
  await expect(select).toHaveValue('dif-positive');

  const codes = ['510300', '159915', '510500', '512100', '513100', '588000'];
  const scenarios: Array<{ condition: string; verdicts: string[] }> = [
    { condition: 'golden-cross', verdicts: ['匹配', '不匹配', '不匹配', '不匹配', '不匹配', '不匹配'] },
    { condition: 'death-cross', verdicts: ['不匹配', '匹配', '不匹配', '不匹配', '不匹配', '不匹配'] },
    { condition: 'histogram-rising', verdicts: ['匹配', '不匹配', '匹配', '匹配', '匹配', '不匹配'] },
    { condition: 'histogram-falling', verdicts: ['不匹配', '匹配', '不匹配', '不匹配', '不匹配', '匹配'] },
    { condition: 'histogram-expanding', verdicts: ['匹配', '不匹配', '不匹配', '匹配', '匹配', '不匹配'] },
    { condition: 'histogram-contracting', verdicts: ['不匹配', '匹配', '匹配', '不匹配', '不匹配', '匹配'] },
  ];

  for (const scenario of scenarios) {
    await select.selectOption(scenario.condition);
    for (let index = 0; index < codes.length; index += 1) {
      const row = page.getByTestId('results').locator('tbody tr').filter({ hasText: codes[index] }).first();
      await expect(row.locator('.scanner-verdict'), `${scenario.condition} / ${codes[index]}`).toHaveText(scenario.verdicts[index]);
    }
  }
});

test('简单条件确定性映射为既有 Rule 并持久化到配置', async ({ page }) => {
  await openScanner(page);
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  const select = monthlyRules.getByLabel('MACD 筛选条件').last();

  const metric = (name: 'dif' | 'dea' | 'histogram', lagBars: 0 | 1 | 2, transform?: 'abs') => ({
    kind: 'metric', metric: name, lagBars, ...(transform ? { transform } : {}),
  });
  const zero = { kind: 'constant', value: 0, unit: 'canonical-price-difference' };
  const histCompare = (op: 'gt' | 'lt' | 'eq', transform?: 'abs') => [
    { kind: 'compare', left: metric('histogram', 0, transform), op, right: metric('histogram', 1, transform) },
  ];
  const expectedRules: Array<{ condition: string; rules: unknown[] }> = [
    { condition: 'dif-positive', rules: [{ kind: 'compare', left: metric('dif', 0), op: 'gt', right: zero }] },
    { condition: 'dif-zero', rules: [{ kind: 'compare', left: metric('dif', 0), op: 'eq', right: zero }] },
    { condition: 'dif-negative', rules: [{ kind: 'compare', left: metric('dif', 0), op: 'lt', right: zero }] },
    { condition: 'dif-above-dea', rules: [{ kind: 'compare', left: metric('dif', 0), op: 'gt', right: metric('dea', 0) }] },
    { condition: 'dif-equal-dea', rules: [{ kind: 'compare', left: metric('dif', 0), op: 'eq', right: metric('dea', 0) }] },
    { condition: 'dif-below-dea', rules: [{ kind: 'compare', left: metric('dif', 0), op: 'lt', right: metric('dea', 0) }] },
    { condition: 'golden-cross', rules: [{ kind: 'cross', metric: 'histogram', direction: 'up', withinBars: 1 }] },
    { condition: 'death-cross', rules: [{ kind: 'cross', metric: 'histogram', direction: 'down', withinBars: 1 }] },
    { condition: 'histogram-rising', rules: histCompare('gt') },
    { condition: 'histogram-falling', rules: histCompare('lt') },
    { condition: 'histogram-unchanged', rules: histCompare('eq') },
    { condition: 'histogram-expanding', rules: histCompare('gt', 'abs') },
    { condition: 'histogram-contracting', rules: histCompare('lt', 'abs') },
    { condition: 'histogram-length-unchanged', rules: histCompare('eq', 'abs') },
  ];

  for (const expected of expectedRules) {
    await select.selectOption(expected.condition);
    await expect.poll(async () => {
      const stored = await p4ReadStoredConfig(page) as Record<string, any> | undefined;
      return stored?.monthly?.rules;
    }, { message: expected.condition }).toEqual(expected.rules);
  }

  // 连续 N 次变化展开为相邻柱体原子规则链。
  await select.selectOption('histogram-length-unchanged');
  await monthlyRules.getByLabel('连续变化次数').selectOption('2');
  await expect.poll(async () => {
    const stored = await p4ReadStoredConfig(page) as Record<string, any> | undefined;
    return stored?.monthly?.rules;
  }).toEqual([
    { kind: 'compare', left: metric('histogram', 0, 'abs'), op: 'eq', right: metric('histogram', 1, 'abs') },
    { kind: 'compare', left: metric('histogram', 1, 'abs'), op: 'eq', right: metric('histogram', 2, 'abs') },
  ]);
});