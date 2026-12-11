import { describe, it, expect } from 'vitest';
import { buildEtfScanRow, buildEtfScanSnapshot, type ScanInputRow } from './scan-engine';
import type { DailyBar } from './history';

function genTradingBars(count: number): DailyBar[] {
  const bars: DailyBar[] = [];
  const d = new Date('2024-01-01T00:00:00.000Z');
  while (bars.length < count) {
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) {
      const i = bars.length;
      bars.push({ date: d.toISOString().slice(0, 10), close: 10 + Math.sin(i / 7) * 0.5 + i * 0.003 });
    }
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return bars;
}

function inputRow(overrides: Partial<ScanInputRow> = {}): ScanInputRow {
  const daily = genTradingBars(200);
  const tradingDate = daily[daily.length - 1].date;
  return {
    code: '510300',
    name: '沪深300ETF',
    exchange: 'SH',
    assetClass: 'stock',
    marketScope: 'domestic',
    instrumentStatus: 'active',
    daily,
    historySource: '东方财富',
    quoteSource: '东方财富',
    quoteTime: `${tradingDate} 15:00:00（北京时间）`,
    tradingDate,
    ...overrides,
  };
}

describe('buildEtfScanRow（§7）', () => {
  it('三周期快照齐全，日线 ready', () => {
    const row = buildEtfScanRow(inputRow());
    expect(row.code).toBe('510300');
    expect(row.name).toBe('沪深300ETF');
    expect(row.exchange).toBe('SH');
    expect(['monthly', 'weekly', 'daily']).toEqual(Object.keys(row.periods));
    expect(row.periods.daily.status).toBe('ready');
    expect(row.periods.weekly.status).toBe('ready'); // 周线公式可计算；160 根资格门槛由 filter minBars 判断
    expect(row.periods.monthly.status).toBe('insufficient_history'); // 200 交易日 ≈ 8 月 < 35 月公式最低历史
  });

  it('行级 source tradingDate 与 snapshot asOf 不一致时不确认', () => {
    const row = buildEtfScanRow(inputRow(), '2025-01-02');
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.daily.reason).toContain('asOf 不一致');
  });

  it('缺少可信交易日期时不把原始日线伪装为 confirmed', () => {
    const row = buildEtfScanRow(inputRow({ tradingDate: undefined }));
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.weekly.status).toBe('unavailable');
    expect(row.periods.monthly.status).toBe('unavailable');
    expect(row.periods.daily.historyTail).toHaveLength(0);
    expect(row.periods.daily.reason).toContain('缺少可信源端交易日期');
  });

  it('报价与历史 K 线可来自不同 Provider，但整条历史仍保留单一来源', () => {
    const row = buildEtfScanRow(inputRow({ quoteSource: '腾讯行情', historySource: '东方财富' }));
    expect(row.periods.daily.status).toBe('ready');
    expect(row.historySource).toBe('东方财富');
    expect(row.quoteSource).toBe('腾讯行情');
    expect(row.periods.daily.historyTail.length).toBeGreaterThan(0);
  });

  it('同日 14:59 的日线不进入 confirmed 指标与 historyTail', () => {
    const daily = genTradingBars(200);
    const tradingDate = daily[daily.length - 1].date;
    const row = buildEtfScanRow(inputRow({
      daily,
      tradingDate,
      quoteTime: `${tradingDate} 14:59:59（北京时间）`,
    }));
    expect(row.periods.daily.status).toBe('ready');
    expect(row.periods.daily.lastBarDate).not.toBe(tradingDate);
    expect(row.periods.daily.barCount).toBe(199);
    expect(row.periods.daily.historyTail.at(-1)?.date).not.toBe(tradingDate);
  });

  it('收盘后报价日期缺少对应日线时拒绝把旧历史标记为 confirmed', () => {
    const complete = genTradingBars(200);
    const tradingDate = complete[complete.length - 1].date;
    const row = buildEtfScanRow(inputRow({
      daily: complete.slice(0, -1),
      tradingDate,
      quoteTime: `${tradingDate} 15:00:01（北京时间）`,
    }));
    expect(row.periods.daily.status).toBe('unavailable');
    expect(row.periods.daily.reason).toContain('收盘后报价日期');
    expect(row.periods.daily.historyTail).toHaveLength(0);
  });

  it('同日 15:00 的日线可以确认，但所在周/月聚合仍必须排除', () => {
    const daily = genTradingBars(200);
    const tradingDate = daily[daily.length - 1].date;
    const row = buildEtfScanRow(inputRow({
      daily,
      tradingDate,
      quoteTime: `${tradingDate} 15:00:00（北京时间）`,
    }));
    expect(row.periods.daily.status).toBe('ready');
    expect(row.periods.daily.lastBarDate).toBe(tradingDate);
    expect(row.periods.weekly.lastBarDate! < tradingDate).toBe(true);
    expect(row.periods.monthly.lastBarDate?.slice(0, 7)).not.toBe(tradingDate.slice(0, 7));
  });

  it('官方分类、基准状态与来源证据完整透传', () => {
    const classificationSource = {
      exchange: 'SSE' as const,
      field: 'subClass' as const,
      value: '33',
      referenceUrl: 'https://www.sse.com.cn/example',
    };
    const sourceEvidence = {
      endpoint: 'https://query.sse.com.cn/commonSoaQuery.do',
      queryId: 'FUND_LIST',
      requestParams: { subClass: '01,02,33' },
      requestedAt: '2026-12-10T01:00:00.000Z',
      responseSnapshotDate: null,
    };
    const benchmark = {
      verification: 'pending' as const,
      indexCode: 'HSTECH',
      indexName: '恒生科技指数',
      evidenceSource: sourceEvidence.endpoint,
      sourceUpdatedAt: sourceEvidence.requestedAt,
    };
    const row = buildEtfScanRow(inputRow({
      assetClass: 'unknown',
      marketScope: 'cross_border',
      instrumentStatus: 'unknown',
      benchmark,
      classificationSource,
      sourceEvidence,
    }));
    expect(row.instrumentStatus).toBe('unknown');
    expect(row).toMatchObject({ benchmark, classificationSource, sourceEvidence });
  });

  it('可选字段与资产分类如实透传', () => {
    const row = buildEtfScanRow(inputRow({ code: '159915', exchange: 'SZ', assetClass: 'stock', marketScope: 'domestic', listingDate: '2013-01-08' }));
    expect(row.exchange).toBe('SZ');
    expect(row.listingDate).toBe('2013-01-08');
    expect(row.marketScope).toBe('domestic');
  });
});

describe('buildEtfScanSnapshot（§7）', () => {
  it('整批快照头字段显式记录（模式/调整/各版本/愉悦数）', () => {
    const snap = buildEtfScanSnapshot({ mode: 'confirmed', asOf: '2024-12-31', rows: [inputRow(), inputRow({ code: '159915', exchange: 'SZ' })] });
    expect(snap.schemaVersion).toBe(1);
    expect(snap.mode).toBe('confirmed');
    expect(snap.asOf).toBe('2024-12-31');
    expect(snap.adjustment).toBe('none');
    expect(snap.macdFormulaVersion).toBeTruthy();
    expect(snap.emaSeedPolicy).toBe('first-close-seed');
    expect(snap.aggregationVersion).toBe('aggregation-v1');
    expect(snap.rows).toHaveLength(2);
    expect(new Set(snap.rows.map((r) => r.code))).toEqual(new Set(['510300', '159915']));
  });
});