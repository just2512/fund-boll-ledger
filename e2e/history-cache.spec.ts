import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';
import { build } from 'vite';

async function buildHistoryCacheBrowserBundle(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: resolve(process.cwd(), 'e2e/fixtures/history-cache-browser-entry.ts'),
        name: 'HistoryCacheTest',
        formats: ['iife'],
        fileName: () => 'history-cache-browser-entry.js',
      },
    },
  });

  const outputs = Array.isArray(result)
    ? result.flatMap((item) => item.output)
    : result.output;
  const bundle = outputs.find((item) => item.type === 'chunk');
  if (!bundle || bundle.type !== 'chunk') {
    throw new Error('未能构建 IndexedDB 浏览器验收 bundle');
  }
  return bundle.code;
}

test('真实 IndexedDB 可跨 repository 实例持久化并隔离缓存身份', async ({ page }) => {
  await page.goto('/');
  await page.addScriptTag({ content: await buildHistoryCacheBrowserBundle() });

  const result = await page.evaluate(async () => {
    const api = (window as any).HistoryCacheTest;
    if (!api) throw new Error('IndexedDB 验收 bundle 未挂载');

    const identity = {
      assetType: 'etf',
      code: '990001',
      exchange: 'SH',
      provider: 'eastmoney',
      adjustment: 'none',
      timeframe: '1d',
      schemaVersion: 1,
      parserVersion: 'browser-idb-test-v1',
    };
    const record = api.createHistoryCacheRecord({
      identity,
      fetchedAt: '2026-12-07T05:30:00.000Z',
      bars: [
        { date: '2026-12-03', close: 1.01 },
        { date: '2026-12-04', close: 1.02 },
      ],
    });

    const writer = api.createHistoryCacheRepository(api.createIndexedDbHistoryCacheDriver());
    await writer.save(record);

    // A distinct repository/driver instance must read from IndexedDB, not writer memory.
    const reader = api.createHistoryCacheRepository(api.createIndexedDbHistoryCacheDriver());
    const loaded = await reader.load(identity);
    const otherAdjustment = await reader.load({ ...identity, adjustment: 'qfq' });

    return {
      valid: loaded.valid,
      barCount: loaded.valid ? loaded.record.barCount : null,
      lastBarDate: loaded.valid ? loaded.record.lastBarDate : null,
      differentAdjustment: otherAdjustment.valid ? 'unexpected_hit' : otherAdjustment.reason,
    };
  });

  expect(result).toEqual({
    valid: true,
    barCount: 2,
    lastBarDate: '2026-12-04',
    differentAdjustment: 'cache_missing',
  });
});
