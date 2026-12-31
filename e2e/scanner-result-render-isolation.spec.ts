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
  await expect(page.getByTestId('results').locator('tbody tr')).toHaveCount(1730);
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
  await expect(page.getByTestId('results').locator('tbody tr')).toHaveCount(1730);
});

test('展开/收起单行详情只重新渲染该行', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    const probe = { rowRenders: 0, panelRenders: 0 };
    (window as any).__ROW_RENDER_PROBE__ = probe;

    const nameOf = (fiber: any): string => {
      const type = fiber && fiber.elementType;
      if (!type) return '';
      if (typeof type === 'string') return type;
      if (type.displayName) return type.displayName;
      if (type.type) return type.type.displayName || type.type.name || '';
      return type.name || '';
    };
    const countRendered = (root: any, target: string): number => {
      let count = 0;
      const stack: any[] = [root.current];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node) continue;
        if (nameOf(node) === target && (node.flags & 1) !== 0) count += 1;
        if (node.child) stack.push(node.child);
        if (node.sibling) stack.push(node.sibling);
      }
      return count;
    };
    const hook = {
      supportsFiber: true,
      isDisabled: false,
      inject() { return 1; },
      onCommitFiberRoot(_id: number, root: any) {
        probe.rowRenders += countRendered(root, 'ScannerResultRow');
        probe.panelRenders += countRendered(root, 'ScannerResultsPanel');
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
  await expect(page.getByTestId('results').locator('tbody tr')).toHaveCount(1730);

  await page.evaluate(() => {
    const probe = (window as any).__ROW_RENDER_PROBE__;
    probe.rowRenders = 0;
    probe.panelRenders = 0;
  });
  const firstRow = page.getByTestId('results').locator('tbody tr').first();
  const topLevelRowCount = () => page.getByTestId('results').evaluate((table) => table.querySelectorAll(':scope > tbody > tr').length);
  await firstRow.getByRole('button', { name: '查看详情' }).click();
  await expect(page.getByTestId('scanner-result-details')).toBeVisible();
  await expect.poll(topLevelRowCount).toBe(1731);
  const afterExpand = await page.evaluate(() => ({ ...(window as any).__ROW_RENDER_PROBE__ }));
  expect(afterExpand.rowRenders).toBe(1);
  expect(afterExpand.panelRenders).toBe(1);

  await page.evaluate(() => {
    const probe = (window as any).__ROW_RENDER_PROBE__;
    probe.rowRenders = 0;
    probe.panelRenders = 0;
  });
  await firstRow.getByRole('button', { name: '收起详情' }).click();
  await expect(page.getByTestId('scanner-result-details')).toHaveCount(0);
  await expect.poll(topLevelRowCount).toBe(1730);
  const afterCollapse = await page.evaluate(() => ({ ...(window as any).__ROW_RENDER_PROBE__ }));
  expect(afterCollapse.rowRenders).toBe(1);
  expect(afterCollapse.panelRenders).toBe(1);
});
