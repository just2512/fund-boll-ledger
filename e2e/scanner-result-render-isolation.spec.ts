import { expect, test } from '@playwright/test';
import { build } from 'vite';
import { createServer, type Server } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

let staticServer: Server | undefined;
let harnessBuildDir = '';
let harnessUrl = '';

function listFiles(dir: string, root: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, root, out);
    else out.push(path.relative(root, full));
  }
  return out;
}

test.beforeAll(async () => {
  harnessBuildDir = path.resolve('test-results/scanner-render-isolation-harness');
  await build({
    root: process.cwd(),
    logLevel: 'error',
    build: {
      outDir: harnessBuildDir,
      emptyOutDir: true,
      rollupOptions: { input: path.resolve('e2e/fixtures/scanner-render-harness.html') },
    },
  });
  const files = listFiles(harnessBuildDir, harnessBuildDir);
  const htmlRel = files.find((file) => file.endsWith('scanner-render-harness.html'));
  if (!htmlRel) throw new Error('scanner render harness HTML was not built');
  staticServer = createServer((request, response) => {
    const relative = decodeURIComponent((request.url || '/').split('?')[0]).replace(/^\/+/, '');
    const filePath = path.join(harnessBuildDir, relative);
    if (!filePath.startsWith(harnessBuildDir) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      response.writeHead(404);
      response.end('not found');
      return;
    }
    const types: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.svg': 'image/svg+xml',
    };
    response.writeHead(200, { 'content-type': types[path.extname(filePath)] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(response);
  });
  await new Promise<void>((resolve) => { staticServer!.listen(0, '127.0.0.1', resolve); });
  const address = staticServer.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  harnessUrl = `http://127.0.0.1:${port}/${htmlRel.split(path.sep).join('/')}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => { if (!staticServer) return resolve(); staticServer.close(() => resolve()); });
  if (harnessBuildDir) fs.rmSync(harnessBuildDir, { recursive: true, force: true });
});

function point(dif: number, dea: number, close: number) {
  const histogram = 2 * (dif - dea);
  return { date: '2026-12-05', close, dif, dea, histogram, provisional: false };
}

function period(periodKey: 'monthly' | 'weekly' | 'daily', positive: boolean) {
  const dif = positive ? 0.02 : -0.02;
  const dea = positive ? 0.01 : -0.01;
  const close = positive ? 4 : 2;
  return {
    period: periodKey,
    status: 'ready',
    dif,
    dea,
    difMinusDea: dif - dea,
    histogram: 2 * (dif - dea),
    close,
    barCount: 120,
    lastBarDate: '2026-12-05',
    provisional: false,
    historyTail: [point(dif, dea, close)],
  };
}

function makeSnapshot(rowCount: number) {
  return {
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
    rows: Array.from({ length: rowCount }, (_, index) => {
      const positive = index % 3 === 0;
      return {
        code: String(100000 + index),
        name: `测试ETF${index}`,
        exchange: index % 2 === 0 ? 'SH' : 'SZ',
        assetClass: 'stock',
        marketScope: 'domestic',
        instrumentStatus: 'active',
        historySource: '东方财富',
        periods: {
          monthly: period('monthly', positive),
          weekly: period('weekly', positive),
          daily: period('daily', positive),
        },
        fetchedAt: '2026-12-06T00:00:00Z',
        issues: [],
      };
    }),
  };
}

test('进度更新不触发 1,730 行结果表重新渲染', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const probe = {
      commits: 0,
      panelRenders: 0,
      panelProgressRenders: 0,
      panelFinishRenders: 0,
      reset() {
        this.commits = 0;
        this.panelRenders = 0;
        this.panelProgressRenders = 0;
        this.panelFinishRenders = 0;
      },
    };
    (window as any).__RENDER_PROBE__ = probe;

    const nameOf = (fiber: any): string => {
      const type = fiber && fiber.elementType;
      if (!type) return '';
      if (typeof type === 'string') return type;
      if (type.displayName) return type.displayName;
      if (type.type) return type.type.displayName || type.type.name || '';
      return type.name || '';
    };
    const findPath = (rootFiber: any, target: string, fiber: any, path: number[]): { fiber: any; path: number[] } | null => {
      let node = fiber;
      let index = 0;
      while (node) {
        if (nameOf(node) === target) return { fiber: node, path: [...path, index] };
        if (node.child) {
          const found = findPath(rootFiber, target, node.child, [...path, index]);
          if (found) return found;
        }
        node = node.sibling;
        index += 1;
      }
      return null;
    };
    const follow = (rootFiber: any, path: number[]) => {
      let node = rootFiber.child;
      for (let depth = 0; depth < path.length; depth += 1) {
        let index = path[depth];
        while (node && index > 0) {
          node = node.sibling;
          index -= 1;
        }
        if (!node) return null;
        if (depth === path.length - 1) return node;
        node = node.child;
      }
      return null;
    };
    const trackers = [
      { name: 'ScannerResultsPanel', path: null as number[] | null, onRender: (phase: string) => {
        probe.panelRenders += 1;
        if (phase === 'progress') probe.panelProgressRenders += 1;
        if (phase === 'finish') probe.panelFinishRenders += 1;
      } },
    ];
    const hook = {
      supportsFiber: true,
      isDisabled: false,
      inject() { return 1; },
      onCommitFiberRoot(_id: number, root: any) {
        probe.commits += 1;
        const phase = (window as any).__HARNESS_PHASE__ || 'idle';
        for (const tracker of trackers) {
          let fiber = tracker.path ? follow(root.current, tracker.path) : null;
          if (fiber && nameOf(fiber) !== tracker.name) fiber = null;
          if (!fiber) {
            const found = findPath(root.current, tracker.name, root.current.child, []);
            if (found) {
              tracker.path = found.path;
              fiber = found.fiber;
            } else {
              tracker.path = null;
            }
          }
          if (fiber && ((fiber.flags & 1) !== 0)) tracker.onRender(phase);
        }
      },
    };
    Object.defineProperty(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__', {
      value: hook,
      configurable: true,
    });
  });

  await page.goto(harnessUrl);
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();

  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');

  const snapshot = makeSnapshot(1730);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'scan.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(snapshot)),
  });
  await expect(page.getByText(/已加载快照：1730 只 ETF/)).toBeVisible();
  await expect(page.getByTestId('summary')).toContainText('总数 1730');
  const flatLoaded = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="results"] tbody tr.scanner-virtual-row')];
    return {
      totalNodes: document.getElementsByTagName('*').length,
      renderedRows: rows.length,
      firstCode: rows[0]?.querySelector('td')?.textContent?.trim() ?? null,
      lastCode: rows[rows.length - 1]?.querySelector('td')?.textContent?.trim() ?? null,
      rowHeight: rows[0]?.getBoundingClientRect().height ?? null,
    };
  });
  console.log('RESULTS_DOM_SNAPSHOT', JSON.stringify({ phase: 'flat-loaded', ...flatLoaded }));
  expect(flatLoaded.renderedRows).toBeGreaterThan(0);
  expect(flatLoaded.renderedRows).toBeLessThan(200);
  await expect(page.getByTestId('results').locator('tbody tr.scanner-virtual-row')).not.toHaveCount(1730);
  await page.evaluate((value) => {
    (window as any).__HARNESS_SNAPSHOT__ = value;
  }, snapshot);

  await page.evaluate(() => {
    (window as any).__RENDER_PROBE__.reset();
    (window as any).__HARNESS_PHASE__ = 'progress';
  });
  const client = await page.context().newCDPSession(page);
  await client.send('Performance.enable');
  const readMetrics = async () => {
    const { metrics } = await client.send('Performance.getMetrics');
    const pick = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
    return {
      taskDuration: pick('TaskDuration'),
      scriptDuration: pick('ScriptDuration'),
      layoutDuration: pick('LayoutDuration'),
      recalcStyleDuration: pick('RecalcStyleDuration'),
      layoutCount: pick('LayoutCount'),
      recalcStyleCount: pick('RecalcStyleCount'),
    };
  };
  const metricsBefore = await readMetrics();
  const startedAt = Date.now();

  await page.getByRole('button', { name: '手动刷新扫描' }).click();
  await page.waitForFunction(
    () => (window as any).__HARNESS_PHASE__ === 'finish'
      && [...document.querySelectorAll('.scanner-notice')].some((node) => (node.textContent || '').includes('扫描完成')),
    null,
    { timeout: 100_000, polling: 250 },
  );
  await page.evaluate(() => { (window as any).__HARNESS_PHASE__ = 'done'; });
  await page.waitForTimeout(100);

  const metricsAfter = await readMetrics();
  const observation = await page.evaluate(() => ({
    probe: { ...(window as any).__RENDER_PROBE__ },
    ticks: (window as any).__HARNESS_TICKS__,
    timing: (window as any).__HARNESS_TIMING__,
    progressText: [...document.querySelectorAll('.scanner-notice')].map((node) => node.textContent || '').join(' | '),
  }));
  const metrics = {
    wallMs: Date.now() - startedAt,
    taskDurationMs: Number((((metricsAfter.taskDuration - metricsBefore.taskDuration) * 1000)).toFixed(2)),
    scriptDurationMs: Number((((metricsAfter.scriptDuration - metricsBefore.scriptDuration) * 1000)).toFixed(2)),
    layoutDurationMs: Number((((metricsAfter.layoutDuration - metricsBefore.layoutDuration) * 1000)).toFixed(2)),
    recalcStyleDurationMs: Number((((metricsAfter.recalcStyleDuration - metricsBefore.recalcStyleDuration) * 1000)).toFixed(2)),
    layoutCount: metricsAfter.layoutCount - metricsBefore.layoutCount,
    recalcStyleCount: metricsAfter.recalcStyleCount - metricsBefore.recalcStyleCount,
  };
  console.log('RENDER_ISOLATION_METRICS', JSON.stringify({ ...observation, metrics }));

  expect(observation.ticks).toBe(1730);
  expect(observation.probe.panelRenders).toBe(1);
  expect(observation.probe.panelProgressRenders).toBe(0);
  expect(observation.probe.panelFinishRenders).toBe(1);
  expect(observation.probe.commits).toBeGreaterThan(100);
  const flatAfterRefresh = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('[data-testid="results"] tbody tr.scanner-virtual-row')];
    return {
      totalNodes: document.getElementsByTagName('*').length,
      renderedRows: rows.length,
      firstCode: rows[0]?.querySelector('td')?.textContent?.trim() ?? null,
      lastCode: rows[rows.length - 1]?.querySelector('td')?.textContent?.trim() ?? null,
    };
  });
  console.log('RESULTS_DOM_SNAPSHOT', JSON.stringify({ phase: 'flat-after-refresh', ...flatAfterRefresh }));
  expect(flatAfterRefresh.renderedRows).toBeGreaterThan(0);
  expect(flatAfterRefresh.renderedRows).toBeLessThan(200);
  await expect(page.getByTestId('summary')).toContainText('总数 1730');
});

function makeGroupedSnapshot(rowCount: number) {
  const base = makeSnapshot(rowCount);
  return {
    ...base,
    rows: base.rows.map((row, index) => {
      if (index % 17 === 0) return row;
      const groupIndex = index % 12;
      return {
        ...row,
        benchmark: {
          verification: 'verified',
          indexProvider: '中证指数',
          indexCode: `000${String(groupIndex).padStart(3, '0')}`,
          indexName: `测试指数${groupIndex}`,
          indexMethodologyVersion: '2020-06',
          returnType: 'price_return',
          currency: 'CNY',
          fxHedged: false,
        },
      };
    }),
  };
}

test('扫描结果虚拟化：完整数据可访问、末尾行可操作、滚动/搜索/详情/分组保持正确', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(harnessUrl);
  await expect(page.getByRole('heading', { name: '扫描结果' })).toBeVisible();
  await page.locator('.scanner-period-head input[type="checkbox"]').nth(0).check();
  const monthlyRules = page.getByTestId('rules-monthly');
  await monthlyRules.getByRole('button', { name: '＋ 加规则' }).click();
  await monthlyRules.getByLabel('MACD 筛选条件').last().selectOption('dif-positive');

  const snapshot = makeSnapshot(1730);
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'virtual-flat.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(snapshot)),
  });
  await expect(page.getByText(/已加载快照：1730 只 ETF/)).toBeVisible();
  await expect(page.getByTestId('summary')).toContainText('总数 1730');

  const flatInitial = await page.evaluate(() => {
    const container = document.querySelector('[data-testid="results"]') as HTMLElement;
    const containerRect = container.getBoundingClientRect();
    const rows = [...container.querySelectorAll('tbody tr.scanner-virtual-row')];
    const visible = rows.filter((node) => {
      const rect = node.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > containerRect.top && rect.top < containerRect.bottom;
    });
    const codeOf = (node: Element) => node.querySelector('td')?.textContent?.trim() ?? null;
    return {
      totalNodes: document.getElementsByTagName('*').length,
      renderedRows: rows.length,
      visibleRows: visible.length,
      firstVisibleCode: visible.length ? codeOf(visible[0]) : null,
      lastVisibleCode: visible.length ? codeOf(visible[visible.length - 1]) : null,
    };
  });
  console.log('RESULTS_VIRTUAL_FLAT_INITIAL', JSON.stringify(flatInitial));
  expect(flatInitial.renderedRows).toBeGreaterThan(0);
  expect(flatInitial.renderedRows).toBeLessThan(200);

  // 搜索任意末尾代码：完整 1730 条数据仍可访问。
  const searchInput = page.getByPlaceholder('按代码 / 名称过滤');
  await searchInput.fill('101729');
  const searchedRow = page.getByTestId('results').locator('tbody tr.scanner-virtual-row').filter({ hasText: '101729' });
  await expect(searchedRow).toBeVisible();
  await expect(searchedRow).toContainText('测试ETF1729');
  await searchInput.fill('');
  await expect(page.getByTestId('results').locator('tbody tr.scanner-virtual-row').first()).toContainText('100000');

  // 滚动到末尾：最后一行必须可见且可操作。
  const flatScroll = page.locator('.scanner-results-scroll');
  const flatScrollTiming = await page.evaluate(async () => {
    const el = document.querySelector('.scanner-results-scroll') as HTMLElement;
    const startedAt = performance.now();
    el.scrollTop = el.scrollHeight;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { ms: Number((performance.now() - startedAt).toFixed(2)), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  });
  const lastRow = page.getByTestId('results').locator('tbody tr.scanner-virtual-row').filter({ hasText: '101729' });
  await expect(lastRow).toBeVisible();
  const flatBottom = await page.evaluate(() => {
    const container = document.querySelector('.scanner-results-scroll') as HTMLElement;
    const rows = [...container.querySelectorAll('tbody tr.scanner-virtual-row')];
    const visible = rows.filter((node) => {
      const rect = node.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > containerRect.top && rect.top < containerRect.bottom;
    });
    const codeOf = (node: Element) => node.querySelector('td')?.textContent?.trim() ?? null;
    return {
      totalNodes: document.getElementsByTagName('*').length,
      renderedRows: rows.length,
      visibleRows: visible.length,
      firstVisibleCode: visible.length ? codeOf(visible[0]) : null,
      lastVisibleCode: visible.length ? codeOf(visible[visible.length - 1]) : null,
    };
  });
  console.log('RESULTS_VIRTUAL_FLAT_BOTTOM', JSON.stringify({ ...flatBottom, scrollTiming: flatScrollTiming }));
  expect(flatBottom.renderedRows).toBeGreaterThan(0);
  expect(flatBottom.renderedRows).toBeLessThan(200);
  expect(flatBottom.lastVisibleCode).toBe('101729');

  // 展开末尾行详情：详情可见、不被裁剪；继续保持窗口化，不挂载全量行。
  await lastRow.getByRole('button', { name: '查看详情' }).click();
  await expect(lastRow.getByRole('button', { name: '收起详情' })).toBeVisible();
  const detailRow = page.getByTestId('results').locator('tbody tr.scanner-detail-row');
  await expect(detailRow).toHaveCount(1);
  await expect(page.getByTestId('scanner-period-detail-monthly')).toBeVisible();
  await detailRow.scrollIntoViewIfNeeded();
  const detailCheck = await page.evaluate(() => {
    const container = document.querySelector('.scanner-results-scroll') as HTMLElement;
    const detail = container.querySelector('tbody tr.scanner-detail-row') as HTMLElement;
    const containerRect = container.getBoundingClientRect();
    const detailRect = detail.getBoundingClientRect();
    return {
      detailHeight: Number(detailRect.height.toFixed(2)),
      detailVisibleInContainer: detailRect.bottom > containerRect.top && detailRect.top < containerRect.bottom,
      renderedRows: container.querySelectorAll('tbody tr.scanner-virtual-row').length,
      scrollHeight: container.scrollHeight,
      scrollTop: container.scrollTop,
    };
  });
  console.log('RESULTS_VIRTUAL_FLAT_DETAIL', JSON.stringify(detailCheck));
  expect(detailCheck.detailHeight).toBeGreaterThan(0);
  expect(detailCheck.detailVisibleInContainer).toBe(true);
  expect(detailCheck.renderedRows).toBeLessThan(200);

  // 加入操作：末尾行操作可用并产生加入请求提示。
  await lastRow.getByRole('button', { name: '加入', exact: true }).click();
  await expect(page.getByText(/101729 加入请求已提交/)).toBeVisible();

  // 已展开末尾行后滚回顶部：窗口仍只渲染少量行，展开行不会被裁剪或丢失。
  await flatScroll.evaluate((el) => { el.scrollTop = 0; });
  await expect(page.getByTestId('results').locator('tbody tr.scanner-virtual-row').first()).toContainText('100000');
  const afterScrollTop = await page.evaluate(() => {
    const container = document.querySelector('.scanner-results-scroll') as HTMLElement;
    return {
      renderedRows: container.querySelectorAll('tbody tr.scanner-virtual-row').length,
      detailRows: container.querySelectorAll('tbody tr.scanner-detail-row').length,
      scrollTop: container.scrollTop,
    };
  });
  console.log('RESULTS_VIRTUAL_FLAT_BACK_TO_TOP', JSON.stringify(afterScrollTop));
  expect(afterScrollTop.renderedRows).toBeLessThan(200);
  expect(afterScrollTop.detailRows).toBe(1);

  // 分组视图：12 个已验证分组 + unresolved 区域，分组行同样窗口化。
  await page.locator('.scanner-actions input[type=file]').setInputFiles({
    name: 'virtual-grouped.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(makeGroupedSnapshot(1730))),
  });
  await expect(page.getByText(/已加载快照：1730 只 ETF/)).toBeVisible();
  await page.getByRole('button', { name: '按指数分组' }).click();
  await expect(page.getByTestId('grouped')).toBeVisible();
  const groupedTop = await page.evaluate(() => {
    const container = document.querySelector('[data-testid="grouped"]') as HTMLElement;
    return {
      totalNodes: document.getElementsByTagName('*').length,
      renderedRows: container.querySelectorAll('tbody tr.scanner-virtual-row').length,
      verifiedGroups: container.querySelectorAll('section.scanner-group').length - container.querySelectorAll('section.scanner-group-unresolved').length,
      comparePanels: container.querySelectorAll('.product-compare').length,
      firstGroupCode: container.querySelector('section.scanner-group tbody tr.scanner-virtual-row td')?.textContent?.trim() ?? null,
    };
  });
  console.log('RESULTS_VIRTUAL_GROUPED_TOP', JSON.stringify(groupedTop));
  expect(groupedTop.verifiedGroups).toBe(12);
  expect(groupedTop.comparePanels).toBe(12);
  expect(groupedTop.renderedRows).toBeGreaterThan(0);
  expect(groupedTop.renderedRows).toBeLessThan(1730);
  expect(groupedTop.renderedRows).toBeLessThan(300);

  // unresolved 区域仍可用：滚动到末尾可见最后一条待核实标的，并可展开详情。
  const groupedScrollTiming = await page.evaluate(async () => {
    const el = document.querySelector('[data-testid="grouped"]') as HTMLElement;
    const startedAt = performance.now();
    el.scrollTop = el.scrollHeight;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { ms: Number((performance.now() - startedAt).toFixed(2)), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
  });
  const unresolvedSection = page.getByTestId('grouped').locator('section.scanner-group-unresolved');
  await expect(unresolvedSection).toContainText('指数信息待核实');
  const lastUnresolvedRow = unresolvedSection.locator('tbody tr.scanner-virtual-row').filter({ hasText: '101717' });
  await expect(lastUnresolvedRow).toBeVisible();
  await lastUnresolvedRow.getByRole('button', { name: '查看详情' }).click();
  await expect(unresolvedSection.locator('tbody tr.scanner-detail-row')).toHaveCount(1);
  await expect(unresolvedSection.getByTestId('scanner-period-detail-monthly')).toBeVisible();
  const groupedBottom = await page.evaluate(() => {
    const container = document.querySelector('[data-testid="grouped"]') as HTMLElement;
    return {
      totalNodes: document.getElementsByTagName('*').length,
      renderedRows: container.querySelectorAll('tbody tr.scanner-virtual-row').length,
    };
  });
  console.log('RESULTS_VIRTUAL_GROUPED_BOTTOM', JSON.stringify({ ...groupedBottom, scrollTiming: groupedScrollTiming }));
  expect(groupedBottom.renderedRows).toBeLessThan(300);
  expect(groupedBottom.renderedRows).toBeGreaterThan(0);

  // 分组中段滚动后仍只渲染少量行。
  await page.getByTestId('grouped').evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
  await page.waitForTimeout(100);
  const groupedMiddle = await page.evaluate(() => {
    const container = document.querySelector('[data-testid="grouped"]') as HTMLElement;
    return {
      renderedRows: container.querySelectorAll('tbody tr.scanner-virtual-row').length,
      scrollTop: container.scrollTop,
      visibleCodes: [...container.querySelectorAll('tbody tr.scanner-virtual-row')].slice(0, 3).map((row) => row.querySelector('td')?.textContent?.trim() ?? ''),
    };
  });
  console.log('RESULTS_VIRTUAL_GROUPED_MIDDLE', JSON.stringify(groupedMiddle));
  expect(groupedMiddle.renderedRows).toBeGreaterThan(0);
  expect(groupedMiddle.renderedRows).toBeLessThan(300);
});
