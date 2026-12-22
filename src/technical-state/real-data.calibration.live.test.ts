declare const process: { env: Record<string, string | undefined> };

import { describe, expect, it } from 'vitest';
import { fetchConfirmedTechnicalHistory, fetchLatestQuote } from '../market-data';
import { calculateTechnicalStateSnapshot } from './engine';
import { BOLL_STATE_CONFIG_BY_INTERVAL, BOLL_STATE_CONFIG_VERSION, bollStateConfigFor } from './config';
import { MACD_STABILITY_MIN_BARS } from '../macd';
import { calibrateBollHistory } from './calibration';
import { analyzeBollConfigSensitivity, buildBollSensitivityCandidates } from './sensitivity';
import { analyzeMacdHistoryStartSensitivity, analyzeMacdHistoryStartSensitivityAcrossPrefixes } from './macd-seed-sensitivity';
import { hasNoFutureBars, replayConfirmedTechnicalSeries } from './history-replay';
import type { BollInterval } from '../market-data';

const runLive = process.env.RUN_LIVE_TECHNICAL_CALIBRATION === '1';
const instruments = [
  { code: '510300', market: '沪市' as const },
  { code: '510500', market: '沪市' as const },
  { code: '159915', market: '深市' as const },
  { code: '512100', market: '沪市' as const },
];
const intervals: BollInterval[] = ['daily', 'weekly', 'monthly'];

describe('live multi-ETF BOLL historical calibration', () => {
  (runLive ? it : it.skip)('collects real confirmed history, checks rolling replay boundaries, and emits descriptive distributions without selecting thresholds', async () => {
    const reports = [];
    let tencentFallbackProbe: { source: string | undefined; confirmedBars: number; bollParameterSensitivity: ReturnType<typeof analyzeBollConfigSensitivity>; macdSeedRollingSensitivity: ReturnType<typeof analyzeMacdHistoryStartSensitivityAcrossPrefixes> } | undefined;
    let baiduQuoteProbe: { source: string; price: string; previousClose: string; hasTrustedTradingDate: boolean } | undefined;
    for (const instrument of instruments) {
      const request = { code: instrument.code, market: instrument.market };
      const quote = await fetchLatestQuote(request);
      expect(['东方财富', '腾讯行情']).toContain(quote.source);
      expect(quote.tradingDate).toMatch(/^\\d{4}-\\d{2}-\\d{2}$/);
      expect(quote.quotedAt).toBeTruthy();
      for (const interval of intervals) {
        const normalized = await fetchConfirmedTechnicalHistory(request, interval, quote);
        if (normalized.validity !== 'VALID') {
          throw new Error(`${instrument.code} ${interval} 历史不可用：${normalized.reason}`);
        }
        expect(normalized.series.bars.length, `${instrument.code} ${interval} confirmed bars`).toBeGreaterThanOrEqual(MACD_STABILITY_MIN_BARS[interval]);
        if (instrument.code === '510300' && interval === 'daily') {
          const originalFetch = globalThis.fetch;
          globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes('push2his.eastmoney.com')) return new Response('', { status: 503 });
            return originalFetch(input, init);
          };
          try {
            const tencentHistory = await fetchConfirmedTechnicalHistory(request, interval, quote);
            if (tencentHistory.validity !== 'VALID') {
              throw new Error('腾讯备用 K 线实测失败：' + tencentHistory.reason);
            }
            expect(tencentHistory.series.source).toBe('腾讯行情');
            expect(tencentHistory.series.bars.length).toBeGreaterThanOrEqual(35);
            const tencentBollParameterSensitivity = analyzeBollConfigSensitivity(
              tencentHistory.series,
              buildBollSensitivityCandidates('daily'),
            );
            const tencentMacdSeedRollingSensitivity = analyzeMacdHistoryStartSensitivityAcrossPrefixes(
              tencentHistory.series,
              [35, 50, 75, 100, 160, 240],
            );
            expect(tencentBollParameterSensitivity.thresholdSelection).toBe('NOT_PERFORMED');
            expect(tencentBollParameterSensitivity.candidates.every((candidate) => candidate.noFutureBars)).toBe(true);
            expect(tencentMacdSeedRollingSensitivity.candidates.some((candidate) => candidate.sampleCount > 0))
              .toBe(true);
            tencentFallbackProbe = {
              source: tencentHistory.series.source,
              confirmedBars: tencentHistory.series.bars.length,
              bollParameterSensitivity: tencentBollParameterSensitivity,
              macdSeedRollingSensitivity: tencentMacdSeedRollingSensitivity,
            };
          } finally {
            globalThis.fetch = originalFetch;
          }
        }

        if (instrument.code === '510300' && interval === 'daily') {
          const originalFetch = globalThis.fetch;
          globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = input instanceof Request ? input.url : String(input);
            if (url.includes('push2.eastmoney.com/api/qt/stock/get?') || url.includes('qt.gtimg.cn')) return new Response('', { status: 503 });
            return originalFetch(input, init);
          };
          try {
            const baiduQuote = await fetchLatestQuote(request);
            expect(baiduQuote.source).toBe('百度行情');
            expect(Number(baiduQuote.price)).toBeGreaterThan(0);
            expect(Number(baiduQuote.previousClose)).toBeGreaterThan(0);
            expect(baiduQuote.tradingDate).toBeUndefined();
            expect(baiduQuote.quotedAt).toBeUndefined();
            baiduQuoteProbe = {
              source: baiduQuote.source,
              price: baiduQuote.price,
              previousClose: baiduQuote.previousClose,
              hasTrustedTradingDate: baiduQuote.tradingDate !== undefined,
            };
          } finally {
            globalThis.fetch = originalFetch;
          }
        }

        const report = calibrateBollHistory(normalized.series);
        const sensitivity = analyzeBollConfigSensitivity(
          normalized.series,
          buildBollSensitivityCandidates(interval),
        );
        const macdSeedSensitivity = analyzeMacdHistoryStartSensitivity(
          normalized.series,
          [35, 50, 75, 100, 160, 240],
        );
        const macdSeedRollingSensitivity = analyzeMacdHistoryStartSensitivityAcrossPrefixes(
          normalized.series,
          [35, 50, 75, 100, 160, 240],
        );
        expect(sensitivity.thresholdSelection).toBe('NOT_PERFORMED');
        expect(sensitivity.candidates.every((candidate) => candidate.noFutureBars)).toBe(true);
        expect(macdSeedSensitivity.candidates.every((candidate) => candidate.barsUsed === candidate.requestedBars)).toBe(true);
        expect(report.confirmedBarCount).toBe(normalized.series.bars.length);
        expect(report.bollPointCount).toBeGreaterThan(0);

        // Run the production BOLL+MACD engine over every confirmed prefix of the
        // real provider series. Each date must see only bars available on that date.
        const replay = replayConfirmedTechnicalSeries(
          normalized.series,
          (prefix) => calculateTechnicalStateSnapshot(prefix, bollStateConfigFor(prefix.interval), quote.source),
        );
        expect(replay, `${instrument.code} ${interval} replay prefix count`).toHaveLength(normalized.series.bars.length);
        expect(hasNoFutureBars(replay), `${instrument.code} ${interval} replay must not expose future bars`).toBe(true);
        expect(replay.at(-1)?.result, `${instrument.code} ${interval} final replay must match batch calculation`)
          .toEqual(calculateTechnicalStateSnapshot(normalized.series, bollStateConfigFor(interval), quote.source));

        reports.push({
          code: instrument.code,
          market: instrument.market,
          klineSource: normalized.series.source,
          quoteSource: quote.source,
          excludedInProgressBar: normalized.series.excludedInProgressBar,
          parameterSensitivity: sensitivity,
          macdSeedSensitivity,
          macdSeedRollingSensitivity,
          walkForward: {
            replayedPrefixCount: replay.length,
            noFutureBars: hasNoFutureBars(replay),
            finalReplayMatchesBatch: true,
          },
          ...report,
        });
      }
    }
    expect(tencentFallbackProbe?.source, '必须真实请求生产允许的腾讯不复权备用 K 线，不能把百度前复权历史当作 ETF 不复权数据').toBe('腾讯行情');
    expect(baiduQuoteProbe?.source, '必须真实请求百度备用现价并确认昨收解析，不得回退腾讯').toBe('百度行情');
    const sourcePolicyViolations = reports
      .filter((entry) => !['东方财富', '腾讯行情'].includes(entry.klineSource ?? '') || !['东方财富', '腾讯行情'].includes(entry.quoteSource ?? ''))
      .map((entry) => ({ code: entry.code, interval: entry.interval, klineSource: entry.klineSource, quoteSource: entry.quoteSource }));
    const report = {
      schemaVersion: 5,
      sourcePolicy: {
        requiredKlineSources: ['东方财富', '腾讯行情'],
        acceptedQuoteSources: ['东方财富', '腾讯行情'],
        violations: sourcePolicyViolations,
      },
      generatedAt: new Date().toISOString(),
      instruments: instruments.map(({ code }) => code),
      intervals,
      thresholdSelection: 'NOT_PERFORMED',
      productionDisplayConfig: { version: BOLL_STATE_CONFIG_VERSION, status: 'REFERENCE_BASELINE_NOT_OPTIMIZED', byInterval: BOLL_STATE_CONFIG_BY_INTERVAL },
      replayMethod: 'CONFIRMED_PREFIX_ONE_BAR_AT_A_TIME',
      tencentFallbackProbe,
      baiduQuoteProbe,
      reports,
    };
    console.info('LIVE_TECHNICAL_CALIBRATION_JSON_BEGIN');
    console.info(JSON.stringify(report, null, 2));
    console.info('LIVE_TECHNICAL_CALIBRATION_JSON_END');
    expect(sourcePolicyViolations, '真实行情校准只允许生产链路中可确认的东方财富/腾讯不复权历史；现价必须来自带可信交易日期的东方财富/腾讯报价，不能把百度无可信时间戳的现价用于确认历史').toEqual([]);
  }, 120_000);
});
