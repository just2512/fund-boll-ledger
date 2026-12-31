#!/usr/bin/env node
/**
 * Batch34 Worker A — 股票筛选有界并发真实样本对照脚本（2026-12-31）。
 *
 * 真实网络、真实当前源码（通过 Vite SSR loader 直接加载 src/ 下生产 TypeScript）：
 * - 官方股票池 listing 读取已保存的官方原始响应 docs/evidence/stock-screener/raw/，
 *   用生产 parse/normalize 函数重建 OfficialStockListing（不伪造 listing）。
 * - 同一组真实代码、同一真实生产 loader fetchStockDailyHistory：
 *   serial = screenStocks({ concurrency: 1 })，concurrent = screenStocks({})（默认上限 4）。
 * - 记录耗时、加速比、逐行 status/verdict/barCount/错误一致性、失败集合。
 *
 * 用法（仓库根目录执行）：
 *   node docs/evidence/stock-screener/screening-concurrency-20261231/verify.mjs
 *
 * 可选：--group=2|10|20 只跑指定分组（调试用）；默认全部。
 * 输出：脚本所在目录 raw-results.json。
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '../../../..');
const RAW_UNIVERSE_DIR = join(REPO_ROOT, 'docs/evidence/stock-screener/raw');

const args = process.argv.slice(2);
const groupArg = args.find((arg) => arg.startsWith('--group='));
const onlyGroup = groupArg ? Number(groupArg.split('=')[1]) : null;

const SAMPLE_CODES = [
  '600000', '600519', '600036', '601318', '600030', '601166', '600276', '601888', '600887', '600309',
  '000001', '000002', '000333', '000651', '000858', '002415', '002594', '300750', '300059', '300760',
];

const GROUPS = {
  2: ['600000', '000001'],
  10: ['600000', '600519', '600036', '601318', '600030', '000001', '000002', '000333', '000651', '000858'],
  20: SAMPLE_CODES,
};

const SHANGHAI_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const CAPTURED_AT = new Date();
const AS_OF_DATE = SHANGHAI_DATE.format(CAPTURED_AT);

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function loadOfficialListings(universeModule) {
  const {
    classifySseStockType,
    normalizeSseStockRow,
    normalizeSzseStockRow,
    parseSseStockPage,
    parseSzseStockPage,
    SZSE_STOCK_QUERY,
  } = universeModule;
  const listings = [];
  const sourceFiles = [];

  for (const pageNo of [1, 2]) {
    const file = join(RAW_UNIVERSE_DIR, `sse-query-page-${pageNo}.json`);
    const page = parseSseStockPage(readJson(file));
    let excludedB = 0;
    for (const raw of page.rows) {
      if (classifySseStockType(raw) === 'b_share') { excludedB += 1; continue; }
      listings.push(normalizeSseStockRow(raw, {
        requestedAt: null,
        requestParams: { pageNo: String(pageNo), pageSize: String(page.pageSize) },
        responseSnapshotDate: page.snapshotDate,
      }));
    }
    sourceFiles.push({ file: `docs/evidence/stock-screener/raw/sse-query-page-${pageNo}.json`, rows: page.rows.length, excludedB });
  }
  for (let pageNo = 1; pageNo <= 146; pageNo += 1) {
    const padded = String(pageNo).padStart(3, '0');
    const file = join(RAW_UNIVERSE_DIR, `szse-1110-tab1-page-${padded}.json`);
    const page = parseSzseStockPage(readJson(file));
    for (const raw of page.rows) {
      listings.push(normalizeSzseStockRow(raw, {
        requestedAt: null,
        requestParams: { ...SZSE_STOCK_QUERY, PAGENO: String(pageNo) },
        responseSnapshotDate: page.snapshotDate,
      }));
    }
    if (pageNo === 1 || pageNo === 146) {
      sourceFiles.push({ file: `docs/evidence/stock-screener/raw/szse-1110-tab1-page-${padded}.json`, rows: page.rows.length });
    }
  }
  return { listings, sourceFiles };
}

function summarizeRow(row) {
  return {
    code: row.code,
    exchange: row.exchange,
    name: row.name,
    verdict: row.verdict,
    aggregateStatus: row.aggregate.status,
    strategies: Object.fromEntries(row.strategyResults.map((item) => [item.strategyId, item.status])),
    provider: row.provider,
    adjustment: row.adjustment,
    adjustmentVerificationStatus: row.adjustmentVerification?.status ?? null,
    barCount: row.barCount,
    firstBarDate: row.firstBarDate,
    lastBarDate: row.lastBarDate,
    asOfDate: row.asOfDate,
    unknownReasons: [...row.unknownReasons],
    failedHistory: row.provider === null,
  };
}

function compareResults(serialRows, concurrentRows) {
  const orderMatches = serialRows.length === concurrentRows.length
    && serialRows.every((row, index) => row.code === concurrentRows[index].code && row.exchange === concurrentRows[index].exchange);
  const diffs = [];
  if (!orderMatches) diffs.push({ type: 'row_order_or_length' });
  const length = Math.min(serialRows.length, concurrentRows.length);
  for (let index = 0; index < length; index += 1) {
    const left = serialRows[index];
    const right = concurrentRows[index];
    const leftFailure = left.failedHistory || left.unknownReasons.some((reason) => reason.startsWith('HISTORY_UNAVAILABLE:'));
    const rightFailure = right.failedHistory || right.unknownReasons.some((reason) => reason.startsWith('HISTORY_UNAVAILABLE:'));
    if (leftFailure !== rightFailure) {
      diffs.push({ code: left.code, field: 'failure', serial: left.unknownReasons, concurrent: right.unknownReasons });
    }
    for (const field of ['verdict', 'aggregateStatus', 'barCount', 'firstBarDate', 'lastBarDate', 'provider', 'adjustment', 'adjustmentVerificationStatus']) {
      if (left[field] !== right[field]) {
        diffs.push({ code: left.code, field, serial: left[field], concurrent: right[field] });
      }
    }
    if (JSON.stringify(left.strategies) !== JSON.stringify(right.strategies)) {
      diffs.push({ code: left.code, field: 'strategies', serial: left.strategies, concurrent: right.strategies });
    }
  }
  return {
    orderMatches,
    diffs,
    identicalCore: diffs.length === 0,
    serialFailureCodes: serialRows.filter((row) => row.failedHistory).map((row) => row.code),
    concurrentFailureCodes: concurrentRows.filter((row) => row.failedHistory).map((row) => row.code),
  };
}

async function runOne(label, screenStocks, listings, loader, concurrency) {
  const progress = [];
  const state = { inFlight: 0, maxInFlight: 0, calls: 0 };
  const observedLoader = (request) => {
    state.calls += 1;
    state.inFlight += 1;
    if (state.inFlight > state.maxInFlight) state.maxInFlight = state.inFlight;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      state.inFlight -= 1;
    };
    return loader(request).then(
      (result) => { done(); return result; },
      (error) => { done(); throw error; },
    );
  };
  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  let result = null;
  let error = null;
  try {
    result = await screenStocks({
      listings,
      loader: observedLoader,
      asOfDate: AS_OF_DATE,
      ...(concurrency ? { concurrency } : {}),
      onProgress: (item) => progress.push(item),
    });
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(1));
  const finishedAt = new Date().toISOString();
  return {
    label,
    concurrency: concurrency ?? 'default',
    startedAt,
    finishedAt,
    elapsedMs,
    error,
    loaderCalls: state.calls,
    observedMaxInFlight: state.maxInFlight,
    progressCount: progress.length,
    progressMonotonic: progress.every((item, index) => item.completed === index + 1 && item.total === listings.length),
    progressLast: progress[progress.length - 1] ?? null,
    rows: result ? result.rows.map(summarizeRow) : [],
    summary: result ? {
      total: result.summary.total,
      verdictCounts: result.summary.verdictCounts,
      excluded: result.summary.excluded,
      adjustment: result.summary.adjustment,
      asOfDate: result.summary.asOfDate,
      unknownReasonCounts: result.summary.unknownReasonCounts,
    } : null,
  };
}

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: REPO_ROOT,
    configFile: false,
    logLevel: 'error',
    server: { middlewareMode: true },
    appType: 'custom',
  });
  let panelModule;
  let historyModule;
  let universeModule;
  try {
    panelModule = await server.ssrLoadModule('/src/stock-screener/StockScreeningPanel.tsx');
    historyModule = await server.ssrLoadModule('/src/stock-screener/stock-history.ts');
    universeModule = await server.ssrLoadModule('/src/stock-screener/official-stock-universe.ts');
  } finally {
    await server.close();
  }
  const { screenStocks, STOCK_SCREENING_CONCURRENCY_LIMIT } = panelModule;
  const { fetchStockDailyHistory } = historyModule;
  const { listings: allListings, sourceFiles } = loadOfficialListings(universeModule);
  const byCode = new Map();
  for (const item of allListings) {
    if (!byCode.has(item.code)) byCode.set(item.code, item);
  }

  const selectedListings = [];
  const missingCodes = [];
  const rejectedCodes = [];
  for (const code of SAMPLE_CODES) {
    const item = byCode.get(code);
    if (!item) { missingCodes.push(code); continue; }
    if (item.listingStatus !== 'listed' || item.stStatus !== 'not_st') {
      rejectedCodes.push({ code, listingStatus: item.listingStatus, stStatus: item.stStatus });
      continue;
    }
    selectedListings.push(item);
  }
  if (missingCodes.length > 0 || rejectedCodes.length > 0) {
    throw new Error(`样本代码未通过官方股票池校验: missing=${missingCodes.join(',')} rejected=${JSON.stringify(rejectedCodes)}`);
  }
  const listingByCode = new Map(selectedListings.map((item) => [item.code, item]));

  const groupResults = {};
  const groupKeys = [2, 10, 20].filter((size) => onlyGroup === null || onlyGroup === size);
  for (const size of groupKeys) {
    const codes = GROUPS[size];
    const listings = codes.map((code) => listingByCode.get(code));
    const groupStart = new Date().toISOString();
    const serial = await runOne('serial', screenStocks, listings, fetchStockDailyHistory, 1);
    const concurrent = await runOne('concurrent', screenStocks, listings, fetchStockDailyHistory, undefined);
    const comparison = compareResults(serial.rows, concurrent.rows);
    groupResults[size] = {
      size,
      groupStart,
      codes,
      exchanges: codes.map((code) => `${listingByCode.get(code).exchange}:${code}`),
      serial,
      concurrent,
      comparison,
      speedup: concurrent.elapsedMs > 0 ? Number((serial.elapsedMs / concurrent.elapsedMs).toFixed(2)) : null,
    };
    console.log(JSON.stringify({
      group: size,
      serialMs: serial.elapsedMs,
      concurrentMs: concurrent.elapsedMs,
      speedup: groupResults[size].speedup,
      serialMaxInFlight: serial.observedMaxInFlight,
      concurrentMaxInFlight: concurrent.observedMaxInFlight,
      identicalCore: comparison.identicalCore,
      diffCount: comparison.diffs.length,
      serialFailures: comparison.serialFailureCodes,
      concurrentFailures: comparison.concurrentFailureCodes,
    }));
  }

  const output = {
    schemaVersion: 1,
    taskId: 'worker-a-stock-screening-concurrency',
    capturedAt: CAPTURED_AT.toISOString(),
    asOfDate: AS_OF_DATE,
    node: process.version,
    concurrencyLimit: STOCK_SCREENING_CONCURRENCY_LIMIT,
    loader: 'fetchStockDailyHistory (src/stock-screener/stock-history.ts, real network)',
    screener: 'screenStocks (src/stock-screener/StockScreeningPanel.tsx)',
    asyncRunner: 'vite ssrLoadModule (real current source, no mocks/fakes)',
    universeSource: {
      files: sourceFiles,
      totalListings: allListings.length,
      sampleCodes: SAMPLE_CODES,
    },
    groups: groupResults,
  };
  writeFileSync(join(SCRIPT_DIR, 'raw-results.json'), JSON.stringify(output, null, 2) + '\n');
  console.log(`wrote ${join(SCRIPT_DIR, 'raw-results.json')}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
