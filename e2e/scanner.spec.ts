import { expect, test } from '@playwright/test';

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

test('改条件只重求值，不触发行情请求', async ({ page }) => {
  let eastmoneyRequests = 0;
  await page.route('**/eastmoney/**', (route) => { eastmoneyRequests += 1; void route.abort(); });
  await openScanner(page);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'scan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(SNAPSHOT)),
  });
  await configureMonthlyDifPositive(page);
  const before = eastmoneyRequests;
  await page.getByTestId('rules-monthly').getByLabel('MACD 筛选条件').last().selectOption('dif-negative');
  expect(eastmoneyRequests).toBe(before);
  expect(eastmoneyRequests).toBe(0);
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