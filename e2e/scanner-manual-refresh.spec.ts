import { expect, test } from '@playwright/test';

type OfficialFixtureRow = { code: string; name: string; category: string };

function ssePage(row: OfficialFixtureRow): string {
  return 'jsonpCallback(' + JSON.stringify({
    pageHelp: {
      pageNo: 1,
      pageSize: 25,
      pageCount: 1,
      total: 1,
      data: [{
        fundCode: row.code,
        secNameFull: `${row.name}交易型开放式证券投资基金`,
        fundAbbr: row.name,
        subClass: row.category,
        etfApType: '0',
        fundType: '00',
        listingDate: '20120528',
      }],
    },
  }) + ');';
}

function szsePage(row: OfficialFixtureRow) {
  return [{
    metadata: { pageno: 1, pagesize: 20, pagecount: 1, recordcount: 1, subname: '2026-12-07' },
    data: [{
      sys_key: `<a><u>${row.code}</u></a>`,
      jjjcurl: `<a><u>${row.name}</u></a>`,
      jjlb: 'ETF',
      tzlb: row.category,
      ssrq: '2011-12-09',
    }],
  }];
}

async function mockOfficialUniverse(
  page: import('@playwright/test').Page,
  options: {
    sse?: OfficialFixtureRow;
    szse?: OfficialFixtureRow;
    failSseFromCall?: number;
  } = {},
): Promise<{ sseCalls: () => number }> {
  const sse = options.sse ?? { code: '510300', name: '沪深300ETF', category: '01' };
  const szse = options.szse ?? { code: '159915', name: '创业板ETF', category: '股票基金' };
  let sseCalls = 0;

  await page.route('**/commonSoaQuery.do**', async (route) => {
    sseCalls += 1;
    if (options.failSseFromCall !== undefined && sseCalls >= options.failSseFromCall) {
      await route.fulfill({ status: 503, body: 'temporary SSE list failure' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: ssePage(sse),
    });
  });
  await page.route('**/ShowReport/data**', async (route) => {
    await route.fulfill({ json: szsePage(szse) });
  });
  return { sseCalls: () => sseCalls };
}

function dailyKlines(count: number, lastDate: string): string[] {
  const rows: string[] = [];
  const cursor = new Date(`${lastDate}T00:00:00.000Z`);
  while (rows.length < count) {
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) {
      const date = cursor.toISOString().slice(0, 10);
      rows.push(`${date},4.50,4.55,4.60,4.48,1000,4550000,0,0,0,0`);
    }
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  return rows.reverse();
}

async function configureMonthlyDifPositive(page: import('@playwright/test').Page) {
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');
}

test('空配置阻止手动刷新行情', async ({ page }) => {
  let officialUniverseRequests = 0;
  await page.route('**/commonSoaQuery.do**', async (route) => {
    officialUniverseRequests += 1;
    await route.abort();
  });
  await page.route('**/ShowReport/data**', async (route) => {
    officialUniverseRequests += 1;
    await route.abort();
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await expect(page.getByText(/配置无效/)).toBeVisible();

  const refresh = page.getByRole('button', { name: '手动刷新扫描' });
  await expect(refresh).toBeDisabled();
  expect(officialUniverseRequests).toBe(0);
});

test('手动刷新真实调用沪深官方 ETF 池和同源日线，并隔离单只失败', async ({ page }) => {
  const tradingDate = '2026-12-07';
  const quoteTimestamp = String(Math.floor(Date.parse('2026-12-07T07:00:00.000Z') / 1000));
  await mockOfficialUniverse(page);

  await page.route('**/qt.gtimg.cn/**', (route) => route.fulfill({ status: 503, body: 'temporary Tencent quote failure' }));
  await page.route('**/finance.pae.baidu.com/**', (route) => route.fulfill({ status: 503, body: 'temporary Baidu quote failure' }));

  await page.route('**/api/qt/ulist.np/get**', async (route) => {
    const secids = new URL(route.request().url()).searchParams.get('secids')?.split(',') ?? [];
    const diff = secids
      .filter((secid) => secid === '1.510300')
      .map(() => ({
        f12: '510300',
        f13: '1',
        f14: '沪深300ETF',
        f124: Number(quoteTimestamp),
      }));
    // Deliberately omit 159915: it must fall back to the existing single-symbol quote path.
    await route.fulfill({ json: { data: { diff } } });
  });

  await page.route('**/api/qt/stock/get**', async (route) => {
    const secid = new URL(route.request().url()).searchParams.get('secid') ?? '';
    const code = secid.split('.')[1] ?? '';
    if (code === '159915') {
      await route.fulfill({ status: 503, body: 'temporary quote failure' });
      return;
    }
    await route.fulfill({
      json: { data: { f57: '510300', f58: '沪深300ETF', f86: quoteTimestamp } },
    });
  });

  await page.route('**/api/qt/stock/kline/get**', async (route) => {
    const url = new URL(route.request().url());
    const end = url.searchParams.get('end');
    await route.fulfill({
      json: { data: { code: '510300', klines: end === '20500101' ? dailyKlines(2500, tradingDate) : [] } },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '手动刷新扫描' }).click();

  await expect(page.getByText('扫描完成：2 只 ETF')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('results').getByText('沪深300ETF')).toBeVisible();
  await expect(page.getByTestId('results').getByText('创业板ETF')).toBeVisible();
  const failedRegion = page.getByRole('region', { name: '扫描失败和数据异常标的' });
  await expect(failedRegion).toContainText('159915');
  await expect(failedRegion).toContainText('东方财富报价失败');
  await expect(failedRegion).toContainText('腾讯失败');
  await expect(failedRegion).toContainText('百度失败');
  await expect(page.getByTestId('results')).toContainText('510300');
  await expect(page.getByTestId('results')).toContainText('159915');
});


test('取消手动刷新后显示取消状态并恢复刷新入口', async ({ page }) => {
  let releaseUniverse: () => void = () => undefined;
  const universeGate = new Promise<void>((resolve) => { releaseUniverse = resolve; });
  const routeOfficialList = async (route: import('@playwright/test').Route, exchange: 'SSE' | 'SZSE') => {
    await universeGate;
    try {
      if (exchange === 'SSE') {
        await route.fulfill({ status: 200, contentType: 'application/javascript', body: ssePage({ code: '510300', name: '沪深300ETF', category: '01' }) });
      } else {
        await route.fulfill({ json: szsePage({ code: '159915', name: '创业板ETF', category: '股票基金' }) });
      }
    } catch {
      // The browser request is expected to have been aborted by the cancellation action.
    }
  };
  await page.route('**/commonSoaQuery.do**', (route) => routeOfficialList(route, 'SSE'));
  await page.route('**/ShowReport/data**', (route) => routeOfficialList(route, 'SZSE'));

  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'ETF 扫描' }).click();
    await configureMonthlyDifPositive(page);
    const universeRequest = page.waitForRequest((request) =>
      request.url().includes('commonSoaQuery.do') || request.url().includes('/ShowReport/data'),
    );
    await page.getByRole('button', { name: '手动刷新扫描' }).click();
    await universeRequest;
    await page.getByRole('button', { name: '取消扫描' }).click();

    await expect(page.getByText('扫描已取消')).toBeVisible();
    await expect(page.getByRole('button', { name: '手动刷新扫描' })).toBeVisible();
  } finally {
    releaseUniverse();
  }
});


test('手动刷新失败时保留上次成功快照并标记过期，禁止继续加入基金', async ({ page }) => {
  const tradingDate = '2026-12-07';
  const quoteTimestamp = String(Math.floor(Date.parse('2026-12-07T07:00:00.000Z') / 1000));
  let failQuotes = false;
  const universe = await mockOfficialUniverse(page);

  // Fail the batch quote request so the first pass uses the same per-symbol
  // fallback path as the original regression. On the second manual refresh,
  // fail all quote sources after the same-day official-universe cache is hit.
  await page.route('**/api/qt/ulist.np/get**', async (route) => {
    await route.fulfill({ status: 503, body: 'temporary Eastmoney batch quote failure' });
  });
  await page.route('**/qt.gtimg.cn/**', async (route) => {
    await route.fulfill({ status: 503, body: 'temporary Tencent quote failure' });
  });
  await page.route('**/finance.pae.baidu.com/**', async (route) => {
    await route.fulfill({ status: 503, body: 'temporary Baidu quote failure' });
  });
  await page.route('**/sp0.baidu.com/**', async (route) => {
    await route.fulfill({ status: 503, body: 'temporary Baidu proxy quote failure' });
  });
  await page.route('**/api/qt/stock/get**', async (route) => {
    if (failQuotes) {
      await route.fulfill({ status: 503, body: 'temporary Eastmoney quote failure' });
      return;
    }
    const secid = new URL(route.request().url()).searchParams.get('secid') ?? '';
    const code = secid.split('.').at(-1) ?? '510300';
    const name = code === '510300' ? '沪深300ETF' : '创业板ETF';
    await route.fulfill({
      json: { data: { f57: code, f58: name, f86: quoteTimestamp } },
    });
  });
  await page.route('**/api/qt/stock/kline/get**', async (route) => {
    const url = new URL(route.request().url());
    const end = url.searchParams.get('end');
    const code = (url.searchParams.get('secid') ?? '').split('.').at(-1) ?? '510300';
    await route.fulfill({
      json: { data: { code, klines: end === '20500101' ? dailyKlines(2500, tradingDate) : [] } },
    });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'ETF 扫描' }).click();
  await configureMonthlyDifPositive(page);
  await page.getByRole('button', { name: '手动刷新扫描' }).click();
  await expect(page.getByText('扫描完成：2 只 ETF')).toBeVisible({ timeout: 15000 });

  const row = page.getByTestId('results');
  await expect(row.getByText('沪深300ETF')).toBeVisible();
  await expect(row.getByRole('button', { name: '加入' }).first()).toBeEnabled();

  failQuotes = true;
  await page.getByRole('button', { name: '手动刷新扫描' }).click();
  await expect(page.getByTestId('scanner-stale')).toBeVisible({ timeout: 20000 });
  await expect(page.getByText(/扫描失败：ETF 行情全部不可用/)).toBeVisible();
  await expect(row.getByText('沪深300ETF')).toBeVisible();
  await expect(row.getByRole('button', { name: '数据过期' }).first()).toBeDisabled();
  // The official membership was reused; the second refresh failed later in
  // quote acquisition instead of relying on a refetch of the exchange list.
  expect(universe.sseCalls()).toBe(1);
});