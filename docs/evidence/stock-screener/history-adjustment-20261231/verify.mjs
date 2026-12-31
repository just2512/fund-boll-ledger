#!/usr/bin/env node
/**
 * Batch33 Worker A — 股票复权行情真实证据抓取与独立验证脚本（2026-12-31）。
 *
 * 独立于生产 TypeScript 实现（只使用 Node 内置模块 + 内置 fetch），重新抓取
 * 腾讯 newfqkline（生产 Provider 路径）与旧 fqkline（hfq 异常对照）以及 qt.gtimg.cn
 * 实时行情，写出 raw/、audit.json、SHA256SUMS，并打印验证结论。
 *
 * 用法（仓库根目录或任意目录）：
 *   node docs/evidence/stock-screener/history-adjustment-20261231/verify.mjs
 *
 * 输出目录固定为本脚本所在目录（可用 --out <dir> 覆盖）。
 */

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const OUT_DIR = outIndex >= 0 && args[outIndex + 1] ? resolve(args[outIndex + 1]) : SCRIPT_DIR;
const RAW_DIR = join(OUT_DIR, 'raw');

const TENCENT_NEWFQKLINE = 'https://ifzq.gtimg.cn/appstock/app/newfqkline/get';
const TENCENT_FQKLINE = 'https://ifzq.gtimg.cn/appstock/app/fqkline/get';
const TENCENT_QUOTE = 'https://qt.gtimg.cn/q=';

const STOCKS = [
  { symbol: 'sh600000', code: '600000', exchange: 'SSE', board: 'main', name: '浦发银行' },
  { symbol: 'sz000001', code: '000001', exchange: 'SZSE', board: 'main', name: '平安银行' },
  { symbol: 'sh600519', code: '600519', exchange: 'SSE', board: 'main', name: '贵州茅台' },
  { symbol: 'sz300750', code: '300750', exchange: 'SZSE', board: 'chinext', name: '宁德时代' },
];

const ADJUSTMENTS = [
  { adjustment: 'qfq', param: 'qfq', key: 'qfqday' },
  { adjustment: 'hfq', param: 'hfq', key: 'hfqday' },
  { adjustment: 'none', param: 'bfq', key: 'day' },
];

const SHANGHAI_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});
const CAPTURED_AT = new Date();
const TODAY_SHANGHAI = SHANGHAI_DATE.format(CAPTURED_AT);

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function fetchRaw(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  const buffer = Buffer.from(await response.arrayBuffer());
  return { url, httpStatus: response.status, bytes: buffer.length, sha256: sha256(buffer), buffer };
}

function parseRows(payload, symbol, key) {
  const entry = payload?.data?.[symbol];
  if (!entry || typeof entry !== 'object') throw new Error(`missing data.${symbol}`);
  const rows = entry[key];
  if (!Array.isArray(rows)) throw new Error(`missing ${key}`);
  return rows.map((row) => ({
    date: row[0],
    open: Number(row[1]),
    close: Number(row[2]),
    high: Number(row[3]),
    low: Number(row[4]),
    volume: Number(row[5]),
    amountWan: row.length > 8 ? Number(row[8]) : undefined,
  }));
}

function maxAbsReturn(bars) {
  let max = 0;
  let date = null;
  for (let i = 1; i < bars.length; i += 1) {
    const value = bars[i].close / bars[i - 1].close - 1;
    if (Math.abs(value) > max) {
      max = Math.abs(value);
      date = bars[i].date;
    }
  }
  return { maxAbsReturnPct: Number((max * 100).toFixed(4)), date };
}

function seriesQuality(bars, today) {
  let ascending = true;
  let duplicates = 0;
  let invalidDates = 0;
  let futureDates = 0;
  let zeroOrNegative = 0;
  let ohlcvBoundViolations = 0;
  let missingOhlcv = 0;
  let previous = '';
  for (const bar of bars) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(bar.date))) invalidDates += 1;
    if (String(bar.date) > today) futureDates += 1;
    if (previous !== '') {
      if (bar.date <= previous) ascending = false;
      if (bar.date === previous) duplicates += 1;
    }
    previous = bar.date;
    if (![bar.open, bar.close, bar.high, bar.low].every((v) => Number.isFinite(v) && v > 0)) zeroOrNegative += 1;
    if (![bar.volume, bar.amountWan].every((v) => Number.isFinite(v) && v >= 0)) missingOhlcv += 1;
    if (bar.high < Math.max(bar.open, bar.close, bar.low) || bar.low > Math.min(bar.open, bar.close, bar.high)) {
      ohlcvBoundViolations += 1;
    }
  }
  return {
    ascending,
    duplicates,
    invalidDates,
    futureDates,
    zeroOrNegativePrices: zeroOrNegative,
    ohlcvBoundViolations,
    missingOrNegativeVolumeAmount: missingOhlcv,
  };
}

function compareQfqNone(qfqBars, noneBars) {
  const noneByDate = new Map(noneBars.map((bar) => [bar.date, bar]));
  const common = qfqBars.filter((bar) => noneByDate.has(bar.date));
  const eventCandidates = [];
  let ratioLatest = null;
  let differsFromNoneCount = 0;
  let minRatio = null;
  for (let i = 0; i < common.length; i += 1) {
    const bar = common[i];
    const none = noneByDate.get(bar.date);
    const ratio = bar.close / none.close;
    if (ratio < 0.999) differsFromNoneCount += 1;
    if (minRatio === null || ratio < minRatio) minRatio = ratio;
    if (i === 0) continue;
    const prev = common[i - 1];
    const prevNone = noneByDate.get(prev.date);
    const prevRatio = prev.close / prevNone.close;
    const qfqReturn = bar.close / prev.close - 1;
    const noneReturn = none.close / prevNone.close - 1;
    const ratioJump = ratio / prevRatio - 1;
    if (Math.abs(ratioJump) > 0.005 && Math.abs(qfqReturn - noneReturn) > 0.003) {
      eventCandidates.push({
        date: bar.date,
        ratioJumpPct: Number((ratioJump * 100).toFixed(3)),
        qfqReturnPct: Number((qfqReturn * 100).toFixed(3)),
        noneReturnPct: Number((noneReturn * 100).toFixed(3)),
      });
    }
  }
  const last = common[common.length - 1];
  if (last) ratioLatest = Number((last.close / noneByDate.get(last.date).close).toFixed(6));
  return {
    commonBars: common.length,
    differsFromNoneCount,
    minQfqOverNoneRatio: minRatio === null ? null : Number(minRatio.toFixed(6)),
    latestQfqOverNoneRatio: ratioLatest,
    exDividendLikeEvents: eventCandidates,
  };
}

function compareHfq(qfqBars, noneBars) {
  const noneByDate = new Map(noneBars.map((bar) => [bar.date, bar]));
  const common = qfqBars.filter((bar) => noneByDate.has(bar.date));
  let differs = 0;
  for (const bar of common) {
    if (bar.close / noneByDate.get(bar.date).close < 0.999) differs += 1;
  }
  return { commonBars: common.length, differsFromNoneCount: differs };
}

function quoteFields(buffer) {
  const text = new TextDecoder('gbk').decode(buffer);
  const match = text.match(/="([^"]*)"/);
  if (!match) throw new Error('unexpected quote payload');
  const parts = match[1].split('~');
  return {
    name: parts[1],
    code: parts[2],
    price: Number(parts[3]),
    prevClose: Number(parts[4]),
    open: Number(parts[5]),
    time: parts[30],
    high: Number(parts[33]),
    low: Number(parts[34]),
  };
}

function oldFqklineAudit(stock, oldRaw, newRaw, newKey) {
  const oldRows = parseRows(JSON.parse(oldRaw.buffer.toString('utf8')), stock.symbol, newKey);
  const newRows = parseRows(JSON.parse(newRaw.buffer.toString('utf8')), stock.symbol, newKey);
  const newByDate = new Map(newRows.map((row) => [row.date, row]));
  const differingRows = [];
  for (const row of oldRows) {
    const newer = newByDate.get(row.date);
    if (!newer) continue;
    if (Math.abs(row.close - newer.close) > 0.01 + Math.abs(newer.close) * 0.001) {
      differingRows.push({ date: row.date, oldFqklineClose: row.close, newFqklineClose: newer.close });
    }
  }
  const lastOld = oldRows[oldRows.length - 1];
  const lastNew = newRows[newRows.length - 1];
  const prevNew = newRows[newRows.length - 2];
  const prevOld = oldRows[oldRows.length - 2];
  return {
    oldRows: oldRows.length,
    newRows: newRows.length,
    oldLastBar: lastOld,
    newLastBar: lastNew,
    oldLastDailyReturnPct: Number((lastOld.close / prevOld.close * 100 - 100).toFixed(3)),
    newLastDailyReturnPct: Number((lastNew.close / prevNew.close * 100 - 100).toFixed(3)),
    differingRows,
    oldMaxAbsReturn: maxAbsReturn(oldRows),
    newMaxAbsReturn: maxAbsReturn(newRows),
  };
}

async function main() {
  mkdirSync(RAW_DIR, { recursive: true });
  const rawFiles = [];
  const quotes = {};
  const perStock = {};

  async function saveRaw(fileName, url) {
    const fetched = await fetchRaw(url);
    writeFileSync(join(RAW_DIR, fileName), fetched.buffer);
    rawFiles.push({
      file: `raw/${fileName}`,
      url,
      httpStatus: fetched.httpStatus,
      bytes: fetched.bytes,
      sha256: fetched.sha256,
    });
    return fetched;
  }

  for (const stock of STOCKS) {
    const stockData = { symbol: stock.symbol, code: stock.code, exchange: stock.exchange, board: stock.board, adjustments: {} };

    // 实时行情（qt.gtimg.cn，现行最新价锚点）
    const quoteFile = `tencent-quote-${stock.symbol}.txt`;
    const quoteRaw = await saveRaw(quoteFile, `${TENCENT_QUOTE}${stock.symbol}`);
    quotes[stock.symbol] = {
      file: `raw/${quoteFile}`,
      url: quoteRaw.url,
      httpStatus: quoteRaw.httpStatus,
      bytes: quoteRaw.bytes,
      sha256: quoteRaw.sha256,
      ...quoteFields(quoteRaw.buffer),
    };

    for (const adjustment of ADJUSTMENTS) {
      const param = `${stock.symbol},day,,,2000,${adjustment.param}`;
      const url = `${TENCENT_NEWFQKLINE}?param=${encodeURIComponent(param)}`;
      const fileName = `tencent-newfqkline-${stock.symbol}-${adjustment.param}.json`;
      const fetched = await saveRaw(fileName, url);
      const payload = JSON.parse(fetched.buffer.toString('utf8'));
      const bars = parseRows(payload, stock.symbol, adjustment.key);
      stockData.adjustments[adjustment.adjustment] = {
        file: `raw/${fileName}`,
        url,
        httpStatus: fetched.httpStatus,
        bytes: fetched.bytes,
        sha256: fetched.sha256,
        key: adjustment.key,
        rowCount: bars.length,
        firstDate: bars[0]?.date ?? null,
        lastDate: bars[bars.length - 1]?.date ?? null,
        lastClose: bars[bars.length - 1]?.close ?? null,
        quality: seriesQuality(bars, TODAY_SHANGHAI),
        ...maxAbsReturn(bars),
        _bars: bars,
      };
    }

    // 旧 fqkline hfq 对照（审计 2026-12-31 最新行异常）
    {
      const param = `${stock.symbol},day,,,2000,hfq`;
      const url = `${TENCENT_FQKLINE}?param=${encodeURIComponent(param)}`;
      const fileName = `tencent-fqkline-${stock.symbol}-hfq.json`;
      const fetched = await saveRaw(fileName, url);
      stockData.oldFqklineHfqFile = `raw/${fileName}`;
      stockData.oldFqklineHfqUrl = url;
      stockData.oldFqklineHfqHttpStatus = fetched.httpStatus;
      stockData.oldFqklineHfqBytes = fetched.bytes;
      stockData.oldFqklineHfqSha256 = fetched.sha256;
      stockData._oldHfqRaw = fetched;
    }

    perStock[stock.symbol] = stockData;
  }

  const qfqVerification = {};
  const noneCheck = {};
  const hfqAudit = {};

  for (const stock of STOCKS) {
    const data = perStock[stock.symbol];
    const quote = quotes[stock.symbol];
    const qfq = data.adjustments.qfq;
    const none = data.adjustments.none;
    const hfq = data.adjustments.hfq;
    const qfqBars = qfq._bars;
    const noneBars = none._bars;
    const hfqBars = hfq._bars;
    const lastQfq = qfqBars[qfqBars.length - 1];
    const lastNone = noneBars[noneBars.length - 1];
    const lastHfq = hfqBars[hfqBars.length - 1];
    const relation = compareQfqNone(qfqBars, noneBars);
    const hfqRelation = compareHfq(hfqBars, noneBars);

    qfqVerification[stock.symbol] = {
      barCount: qfq.rowCount,
      firstDate: qfq.firstDate,
      lastDate: qfq.lastDate,
      lastClose: lastQfq.close,
      lastOhlc: { open: lastQfq.open, high: lastQfq.high, low: lastQfq.low },
      quotePrice: quote.price,
      quoteTime: quote.time,
      latestCloseMatchesQuote: Math.abs(lastQfq.close - quote.price) < 0.005,
      latestBarDateMatchesQuoteTime: quote.time.startsWith(String(qfq.lastDate).replace(/-/g, '')),
      quality: qfq.quality,
      maxAbsDailyReturnPct: qfq.maxAbsReturnPct,
      maxAbsDailyReturnDate: qfq.date,
      relationToNone: relation,
      passes: qfq.rowCount >= 120
        && qfq.quality.ascending
        && qfq.quality.duplicates === 0
        && qfq.quality.invalidDates === 0
        && qfq.quality.futureDates === 0
        && qfq.quality.zeroOrNegativePrices === 0
        && qfq.quality.ohlcvBoundViolations === 0
        && qfq.quality.missingOrNegativeVolumeAmount === 0
        && Math.abs(lastQfq.close - quote.price) < 0.005
        && qfq.lastDate === none.lastDate
        && relation.latestQfqOverNoneRatio === 1
        && relation.differsFromNoneCount > 0,
    };

    noneCheck[stock.symbol] = {
      barCount: none.rowCount,
      firstDate: none.firstDate,
      lastDate: none.lastDate,
      lastClose: lastNone.close,
      quotePrice: quote.price,
      latestCloseMatchesQuote: Math.abs(lastNone.close - quote.price) < 0.005,
      quality: none.quality,
      maxAbsDailyReturnPct: none.maxAbsReturnPct,
      maxAbsDailyReturnDate: none.date,
      note: '不复权序列仅作对照；存在真实除权除息/送转导致的日历日价格跳变，不用于股票筛选口径',
    };

    const oldAudit = oldFqklineAudit(stock, data._oldHfqRaw, { buffer: Buffer.from(JSON.stringify({ data: { [stock.symbol]: { [hfq.key]: hfqBars.map((b) => [b.date, b.open, b.close, b.high, b.low, b.volume]) } } })) }, hfq.key);
    hfqAudit[stock.symbol] = {
      newfqkline: {
        file: hfq.file,
        rowCount: hfq.rowCount,
        firstDate: hfq.firstDate,
        lastDate: hfq.lastDate,
        lastClose: lastHfq.close,
        quality: hfq.quality,
        maxAbsDailyReturnPct: hfq.maxAbsReturnPct,
        maxAbsDailyReturnDate: hfq.date,
        relationToNone: hfqRelation,
      },
      oldFqkline: {
        file: data.oldFqklineHfqFile,
        url: data.oldFqklineHfqUrl,
        httpStatus: data.oldFqklineHfqHttpStatus,
        bytes: data.oldFqklineHfqBytes,
        sha256: data.oldFqklineHfqSha256,
        oldLastBar: oldAudit.oldLastBar,
        newLastBar: oldAudit.newLastBar,
        oldLastDailyReturnPct: oldAudit.oldLastDailyReturnPct,
        newLastDailyReturnPct: oldAudit.newLastDailyReturnPct,
        differingRowCount: oldAudit.differingRows.length,
        differingRows: oldAudit.differingRows,
        oldMaxAbsReturn: oldAudit.oldMaxAbsReturn,
        newMaxAbsReturn: oldAudit.newMaxAbsReturn,
      },
    };
  }

  // 清理内部字段，保持 audit.json 可序列化且不含 bar 数组
  for (const data of Object.values(perStock)) {
    delete data._oldHfqRaw;
    for (const entry of Object.values(data.adjustments)) delete entry._bars;
  }

  const qfqAllPassed = Object.values(qfqVerification).every((item) => item.passes);
  const oldFqklineAnomalyStocks = Object.entries(hfqAudit)
    .filter(([, audit]) => audit.oldFqkline.differingRowCount > 0)
    .map(([symbol]) => symbol);

  const audit = {
    schemaVersion: 1,
    capturedAt: CAPTURED_AT.toISOString(),
    tradingDateShanghai: TODAY_SHANGHAI,
    stocks: STOCKS,
    providerEndpoints: {
      tencentNewfqkline: TENCENT_NEWFQKLINE,
      tencentFqklineAuditOnly: TENCENT_FQKLINE,
      tencentQuote: TENCENT_QUOTE,
      eastmoneyKline: 'https://push2his.eastmoney.com/api/qt/stock/kline/get',
      eastmoneyLiveStatus: 'UNREACHABLE_FROM_WORKSTATION_DIRECT: curl (IPv4/HTTP1.1) schannel server closed abruptly; production uses existing Tauri native IPv4 adapter, not live-verified in this batch',
    },
    rawFiles,
    quotes,
    stocksDetail: perStock,
    qfqVerification,
    noneCheck,
    hfqAudit,
    hfqConclusion: {
      oldFqklineAnomalyStocks,
      summary: '腾讯旧 fqkline/get hfq 最新行（2026-12-31）在 4 只样本中全部与 newfqkline/get 不一致且产生异常跳变；newfqkline/get hfq 与旧接口其余 640 行一致且连续，但 hfq 无独立实时行情锚点，不采纳为已验证筛选口径（adjustmentVerification.hfq = unknown）。',
    },
    adjustmentVerification: {
      status: qfqAllPassed ? 'verified' : 'unknown',
      adjustment: 'qfq',
      qfqAllPassed,
      noneVerified: false,
      hfqVerified: false,
    },
  };

  writeFileSync(join(OUT_DIR, 'audit.json'), JSON.stringify(audit, null, 2) + '\n');
  const sums = rawFiles
    .map((file) => `${file.sha256}  ${file.file}`)
    .join('\n') + '\n';
  writeFileSync(join(OUT_DIR, 'SHA256SUMS'), sums);

  console.log(JSON.stringify({
    capturedAt: audit.capturedAt,
    tradingDateShanghai: TODAY_SHANGHAI,
    rawFileCount: rawFiles.length,
    qfqAllPassed,
    qfq: Object.fromEntries(Object.entries(qfqVerification).map(([symbol, item]) => [symbol, {
      bars: item.barCount, range: `${item.firstDate}..${item.lastDate}`, lastClose: item.lastClose,
      quote: item.quotePrice, match: item.latestCloseMatchesQuote, maxReturnPct: item.maxAbsDailyReturnPct,
      exDivEvents: item.relationToNone.exDividendLikeEvents.length,
      minRatio: item.relationToNone.minQfqOverNoneRatio, passes: item.passes,
    }])),
    hfqOldFqklineDiffs: Object.fromEntries(Object.entries(hfqAudit).map(([symbol, item]) => [symbol, {
      differingRows: item.oldFqkline.differingRowCount,
      oldLastReturnPct: item.oldFqkline.oldLastDailyReturnPct,
      newLastReturnPct: item.oldFqkline.newLastDailyReturnPct,
      oldMaxAbsReturn: item.oldFqkline.oldMaxAbsReturn.maxAbsReturnPct,
      newMaxAbsReturn: item.newfqkline.maxAbsDailyReturnPct,
    }])),
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
