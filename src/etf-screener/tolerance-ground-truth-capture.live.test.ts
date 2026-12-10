import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculateMacdHistoryFromConfirmedSeries } from '../macd';
import { aggregateMonthly, aggregateWeekly, type DailyBar } from './aggregate';
import type { ConfirmedTechnicalSeries, TechnicalInterval } from '../technical-state/types';

const CANDIDATE_TOLERANCES = [5e-5, 1e-4, 2e-4, 5e-4] as const;
const INSTRUMENTS: Array<[string, 'SH' | 'SZ', string]> = [
  ['510300', 'SH', '沪深300ETF'],
  ['159915', 'SZ', '创业板ETF'],
  ['512880', 'SH', '证券ETF'],
  ['510050', 'SH', '上证50ETF'],
  ['513100', 'SH', '纳指ETF'],
];

interface MacdObservationPoint {
  date: string;
  close: number;
  dif: number;
  dea: number;
  histogram: number;
}

interface ToleranceObservation {
  id: string;
  source: string;
  instrumentCode: string;
  observedAt: string;
  period: TechnicalInterval;
  close: number;
  histogram: number;
}

interface BoundaryCoverage {
  instrumentCode: string;
  period: TechnicalInterval;
  tolerance: number;
  withinSampleFound: boolean;
  outsideSampleFound: boolean;
}

function selectToleranceBoundaryObservations(
  instrumentCode: string,
  period: TechnicalInterval,
  points: readonly MacdObservationPoint[],
  tolerances: readonly number[],
): { observations: ToleranceObservation[]; coverage: BoundaryCoverage[] } {
  const selected = new Map<string, ToleranceObservation>();
  const coverage: BoundaryCoverage[] = [];

  for (const tolerance of tolerances) {
    const ranked = points.map((point) => ({
      point,
      relativeDistance: Math.abs(point.dif - point.dea) / Math.abs(point.close),
    }));
    const within = ranked
      .filter((item) => item.relativeDistance <= tolerance)
      .sort((a, b) => b.relativeDistance - a.relativeDistance || a.point.date.localeCompare(b.point.date))[0];
    const outside = ranked
      .filter((item) => item.relativeDistance > tolerance)
      .sort((a, b) => a.relativeDistance - b.relativeDistance || a.point.date.localeCompare(b.point.date))[0];

    for (const candidate of [within, outside]) {
      if (!candidate) continue;
      const point = candidate.point;
      const id = `${instrumentCode}-${period}-${point.date}`;
      selected.set(id, {
        id,
        source: 'eastmoney-push2his:fqt=0',
        instrumentCode,
        observedAt: `${point.date}T00:00:00.000Z`,
        period,
        close: point.close,
        histogram: point.histogram,
      });
    }
    coverage.push({
      instrumentCode,
      period,
      tolerance,
      withinSampleFound: Boolean(within),
      outsideSampleFound: Boolean(outside),
    });
  }

  return { observations: [...selected.values()], coverage };
}

function confirmedHistory(daily: readonly DailyBar[], period: TechnicalInterval) {
  const confirmedDaily = daily.slice(0, -1);
  const aggregated = period === 'daily'
    ? confirmedDaily
    : period === 'weekly'
      ? aggregateWeekly(confirmedDaily)
      : aggregateMonthly(confirmedDaily);
  const bars = period === 'daily' ? aggregated : aggregated.slice(0, -1);
  const last = bars.at(-1);
  if (!last) throw new Error(`${period} has no confirmed bars`);
  const series: ConfirmedTechnicalSeries = {
    interval: period,
    asOfDate: last.date,
    bars: bars.map((bar) => ({ date: bar.date, close: bar.close })),
    excludedInProgressBar: false,
  };
  const history = calculateMacdHistoryFromConfirmedSeries(series);
  const points = history.filter((point): point is typeof point & {
    dif: number; dea: number; histogram: number;
  } =>
    point.formulaReady
    && Number.isFinite(point.close) && point.close > 0
    && Number.isFinite(point.dif)
    && Number.isFinite(point.dea)
    && Number.isFinite(point.histogram),
  ).map((point) => ({
    date: point.date,
    close: point.close,
    dif: point.dif,
    dea: point.dea,
    histogram: point.histogram,
  }));
  if (points.length === 0) throw new Error(`${period} has no formula-ready MACD observations`);
  for (const point of points) {
    const spread = point.dif - point.dea;
    const normalizedHistogram = point.histogram / 2;
    if (Math.abs(normalizedHistogram - spread) > Math.max(1e-12, Math.abs(spread) * 1e-10)) {
      throw new Error(`${period} ${point.date}: histogram/2 differs from DIF-DEA`);
    }
  }
  return { series, points };
}

describe('P0 tolerance observation boundary selection', () => {
  it('selects the nearest real observations on both sides of each candidate boundary without labels', () => {
    const points: MacdObservationPoint[] = [
      { date: '2026-01-01', close: 1, dif: 0.000049, dea: 0, histogram: 0.000098 },
      { date: '2026-01-02', close: 1, dif: 0.000051, dea: 0, histogram: 0.000102 },
      { date: '2026-01-03', close: 1, dif: 0.000099, dea: 0, histogram: 0.000198 },
      { date: '2026-01-04', close: 1, dif: 0.000101, dea: 0, histogram: 0.000202 },
    ];
    const result = selectToleranceBoundaryObservations('510300', 'daily', points, [5e-5, 1e-4]);
    expect(result.coverage).toEqual([
      { instrumentCode: '510300', period: 'daily', tolerance: 5e-5, withinSampleFound: true, outsideSampleFound: true },
      { instrumentCode: '510300', period: 'daily', tolerance: 1e-4, withinSampleFound: true, outsideSampleFound: true },
    ]);
    expect(result.observations.map((sample) => sample.id)).toEqual([
      '510300-daily-2026-01-01',
      '510300-daily-2026-01-02',
      '510300-daily-2026-01-03',
      '510300-daily-2026-01-04',
    ]);
    expect(result.observations.every((sample) => !('expectedEqual' in sample))).toBe(true);
  });
});

describe.skipIf(!process.env.ETF_TOLERANCE_CAPTURE)('P0 real-market tolerance observation capture', () => {
  it('captures unlabeled boundary observations from five ETF histories for independent review', async () => {
    const historyScript = resolve(process.cwd(), 'scripts/etf-screener/fetch-history.mjs');
    const outputDirectory = resolve(process.cwd(), 'dist-etf-screener');
    await mkdir(outputDirectory, { recursive: true });
    const observations = new Map<string, ToleranceObservation>();
    const coverage: BoundaryCoverage[] = [];
    const instruments: Array<Record<string, unknown>> = [];

    for (const [code, exchange, name] of INSTRUMENTS) {
      execFileSync(process.execPath, [historyScript, code, exchange, '1800'], { stdio: 'inherit' });
      const historyPath = resolve(outputDirectory, `history-${exchange}-${code}.json`);
      const payload = JSON.parse(await readFile(historyPath, 'utf8')) as {
        fetchedAt: string;
        adjustment: string;
        barCount: number;
        firstBarDate?: string;
        lastBarDate?: string;
        bars: DailyBar[];
      };
      if (payload.adjustment !== 'none' || payload.barCount < 1800) {
        throw new Error(`${code}: expected at least 1800 unadjusted daily bars; received ${payload.barCount}`);
      }
      instruments.push({
        code, exchange, name, fetchedAt: payload.fetchedAt, adjustment: payload.adjustment,
        barCount: payload.barCount, firstBarDate: payload.firstBarDate, lastBarDate: payload.lastBarDate,
      });

      for (const period of ['daily', 'weekly', 'monthly'] as const) {
        const { points } = confirmedHistory(payload.bars, period);
        const selected = selectToleranceBoundaryObservations(code, period, points, CANDIDATE_TOLERANCES);
        for (const sample of selected.observations) observations.set(sample.id, sample);
        coverage.push(...selected.coverage);
      }
    }

    const result = {
      schemaVersion: 1,
      purpose: 'unlabeled-real-market-observations-for-independent-review',
      source: 'Eastmoney push2his',
      adjustment: 'none (fqt=0)',
      selection: 'nearest observed point within and outside each candidate relative tolerance; deduplicated by instrument, period, and bar date',
      candidates: CANDIDATE_TOLERANCES,
      capturedAt: new Date().toISOString(),
      instruments,
      coverage,
      observationCount: observations.size,
      observations: [...observations.values()].sort((a, b) =>
        a.instrumentCode.localeCompare(b.instrumentCode)
        || a.period.localeCompare(b.period)
        || a.observedAt.localeCompare(b.observedAt)),
    };
    if (result.observationCount === 0) throw new Error('No boundary observations were captured');
    const outputPath = resolve(outputDirectory, 'tolerance-ground-truth-observations.json');
    await writeFile(outputPath, JSON.stringify(result, null, 2) + '\n', 'utf8');
    console.log(`Captured ${result.observationCount} UNLABELED observations: ${outputPath}`);
    console.log(JSON.stringify({ instruments, coverage, observationCount: result.observationCount }, null, 2));
  }, 240_000);
});
