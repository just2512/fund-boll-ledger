import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TRADING_CALENDAR,
  SSE_TRADING_CALENDAR,
  SZSE_TRADING_CALENDAR,
  calendarForExchange,
  findMissingTradingDays,
  isCalendarCovered,
  isTradingDay,
  previousNonTradingDay,
} from './trading-calendar';

const SSE = SSE_TRADING_CALENDAR;
const SZSE = SZSE_TRADING_CALENDAR;

interface ProvenanceAnnouncement {
  exchange: 'SSE' | 'SZSE';
  year: number;
  kind: 'annual' | 'revision';
  status: 'VERIFIED' | 'MISSING';
  httpStatus: number;
  publishDate: string | null;
  rawFile: string | null;
  sha256: string | null;
  bytes: number;
  url: string;
}

interface Provenance {
  fetchedAt: string;
  coverage: Record<'SSE' | 'SZSE', { start: string; end: string; missingYears: number[] }>;
  announcements: ProvenanceAnnouncement[];
}

const FIXTURE_DIR = new URL('./__fixtures__/p3-calendar/', import.meta.url);
const provenance = JSON.parse(
  readFileSync(new URL('provenance.json', FIXTURE_DIR), 'utf8'),
) as Provenance;

describe('A 股交易日历（§6.2 确认 / §13 P8 调度）', () => {
  it('官方公告覆盖：SSE 与 SZSE 均为 2018-2026 连续，无缺失年份', () => {
    expect(DEFAULT_TRADING_CALENDAR.coverage[0]).toEqual({ start: '2018-01-01', end: '2026-12-31' });
    expect(SZSE.missingYears).toEqual([]);
    expect(SSE.coverage[0]).toEqual({ start: '2018-01-01', end: '2026-12-31' });
    expect(SSE.missingYears).toEqual([]);
    expect(isCalendarCovered('2018-01-01', SZSE)).toBe(true);
    expect(isCalendarCovered('2017-12-31', SZSE)).toBe(false);
    expect(isCalendarCovered('2026-12-31', SZSE)).toBe(true);
    expect(isCalendarCovered('2026-12-31', SSE)).toBe(true);
    expect(isCalendarCovered('2027-01-01', SSE)).toBe(false);
  });

  it('生产默认映射：SH → SSE，SZ → SZSE', () => {
    expect(calendarForExchange('SH')).toBe(SSE_TRADING_CALENDAR);
    expect(calendarForExchange('SZ')).toBe(SZSE_TRADING_CALENDAR);
    expect(calendarForExchange('SSE')).toBe(SSE_TRADING_CALENDAR);
    expect(calendarForExchange('SZSE')).toBe(SZSE_TRADING_CALENDAR);
  });

  it('周末默认休市；工作日默认开市', () => {
    expect(isTradingDay('2026-11-28', SZSE)).toBe(false); // 周六
    expect(isTradingDay('2026-11-29', SZSE)).toBe(false); // 周日
    expect(isTradingDay('2026-11-27', SZSE)).toBe(true); // 周五
    expect(isTradingDay('2024-12-30', SZSE)).toBe(true); // 周一
  });

  it('2019 劳动节修订：5/2、5/3 休市，5/6 开市', () => {
    for (const calendar of [SSE, SZSE]) {
      expect(isTradingDay('2019-04-30', calendar)).toBe(true);
      expect(isTradingDay('2019-05-01', calendar)).toBe(false);
      expect(isTradingDay('2019-05-02', calendar)).toBe(false);
      expect(isTradingDay('2019-05-03', calendar)).toBe(false);
      expect(isTradingDay('2019-05-04', calendar)).toBe(false); // 周六
      expect(isTradingDay('2019-05-06', calendar)).toBe(true);
    }
  });

  it('2020 春节延长：1/31 休市，2/3 开市', () => {
    for (const calendar of [SSE, SZSE]) {
      expect(isTradingDay('2020-01-24', calendar)).toBe(false);
      expect(isTradingDay('2020-01-30', calendar)).toBe(false);
      expect(isTradingDay('2020-01-31', calendar)).toBe(false); // 原公告开市，修订后休市
      expect(isTradingDay('2020-02-02', calendar)).toBe(false); // 周日
      expect(isTradingDay('2020-02-03', calendar)).toBe(true);
    }
  });

  it('2026 公告逐项核对：元旦/春节/清明/劳动/端午/中秋/国庆休市与开市日（SSE 独立核验）', () => {
    const closed: readonly (readonly [string, string])[] = [
      ['2026-01-01', '元旦 周四'],
      ['2026-01-02', '元旦 周五'],
      ['2026-02-16', '春节 周一'],
      ['2026-02-20', '春节 周五'],
      ['2026-02-23', '春节 周一'],
      ['2026-04-06', '清明 周一'],
      ['2026-05-01', '劳动 周五'],
      ['2026-05-04', '劳动 周一'],
      ['2026-05-05', '劳动 周二'],
      ['2026-06-19', '端午 周五'],
      ['2026-09-25', '中秋 周五'],
      ['2026-10-01', '国庆 周四'],
      ['2026-10-05', '国庆 周一'],
      ['2026-10-07', '国庆 周三'],
    ];
    const open: readonly (readonly [string, string])[] = [
      ['2026-02-13', '春节前 周五'],
      ['2026-01-05', '元旦后 周一'],
      ['2026-02-24', '春节后 周二'],
      ['2026-04-07', '清明后 周二'],
      ['2026-05-06', '劳动后 周三'],
      ['2026-06-22', '端午后 周一'],
      ['2026-09-28', '中秋后 周一'],
      ['2026-09-30', '国庆前 周三'],
      ['2026-10-08', '国庆后 周四'],
    ];
    for (const calendar of [SSE, SZSE]) {
      for (const [date, label] of closed) expect(isTradingDay(date, calendar), `${calendar.exchange} ${date} ${label}`).toBe(false);
      for (const [date, label] of open) expect(isTradingDay(date, calendar), `${calendar.exchange} ${date} ${label}`).toBe(true);
    }
    // 公告特别注明的周末日期，两所均不开市
    for (const date of ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10']) {
      expect(isTradingDay(date, SSE), `SSE ${date}`).toBe(false);
      expect(isTradingDay(date, SZSE), `SZSE ${date}`).toBe(false);
    }
  });

  it('2026-10-10 为周六休市；2026-10-08 为两所已核验开市日', () => {
    expect(isTradingDay('2026-10-10', SZSE)).toBe(false);
    expect(isTradingDay('2026-10-10', SSE)).toBe(false); // 周末结构性休市，与年度公告一致
    expect(isTradingDay('2026-10-08', SZSE)).toBe(true);
    expect(isTradingDay('2026-10-08', SSE)).toBe(true);
  });

  it('覆盖区间外工作日 → UNKNOWN/undefined，不默认开市', () => {
    expect(isTradingDay('2026-03-02', SSE)).toBe(true); // SSE 2026 公告已核验
    expect(isTradingDay('2026-03-02', SZSE)).toBe(true); // SZSE 2026 已核验
    expect(isTradingDay('2026-02-16', SSE)).toBe(false); // 春节休市，不是默认开市
    expect(isTradingDay('2017-12-29', SZSE)).toBeUndefined(); // 覆盖起点之前
    expect(isTradingDay('2027-01-04', SZSE)).toBeUndefined(); // 覆盖终点之后
    expect(isTradingDay('2027-01-04', SSE)).toBeUndefined(); // 覆盖终点之后
  });

  it('非法日期 → false（不是交易日，也不是未知）', () => {
    expect(isTradingDay('2026-13-99', SZSE)).toBe(false);
    expect(isTradingDay('2026-02-30', SZSE)).toBe(false);
    expect(isTradingDay('not-a-date', SZSE)).toBe(false);
    expect(isCalendarCovered('not-a-date', SZSE)).toBe(false);
  });

  it('findMissingTradingDays 只在完整覆盖内断言缺 K', () => {
    const present = new Set(['2024-12-27', '2024-12-30']);
    expect(findMissingTradingDays('2024-12-30', '2024-12-31', SZSE, present))
      .toEqual({ days: ['2024-12-31'], coverageComplete: true });
    // 2024-10-01..10-07 为公告休市，只有 10-08 需要 K 线
    expect(findMissingTradingDays('2024-09-30', '2024-10-08', SZSE, new Set(['2024-10-08'])))
      .toEqual({ days: [], coverageComplete: true });
    // 覆盖外 → 不得宣称完整
    expect(findMissingTradingDays('2026-12-31', '2027-01-04', SZSE, new Set()))
      .toEqual({ days: [], coverageComplete: false });
    expect(findMissingTradingDays(undefined, '2027-01-04', SZSE, new Set()).coverageComplete).toBe(false);
    // SSE 2026 已核验：国庆后 10/8 开市，缺该日 K 线可被识别
    expect(findMissingTradingDays('2026-09-30', '2026-10-08', SSE, new Set(['2026-09-30'])))
      .toEqual({ days: ['2026-10-08'], coverageComplete: true });
  });

  it('previousNonTradingDay 对非法日期、非法回看范围和覆盖外安全返回 undefined', () => {
    expect(previousNonTradingDay('2026-02-30', SZSE, 7)).toBeUndefined();
    expect(previousNonTradingDay('not-a-date', SZSE, 7)).toBeUndefined();
    expect(previousNonTradingDay('2026-11-27', SZSE, -1)).toBeUndefined();
    expect(previousNonTradingDay('2026-11-27', SZSE, 1.5)).toBeUndefined();
    expect(previousNonTradingDay('2026-11-28', SZSE, 0)).toBe('2026-11-28');
    expect(previousNonTradingDay('2027-01-04', SZSE, 7)).toBeUndefined();
  });

  it('previousNonTradingDay 向前找非交易日', () => {
    expect(previousNonTradingDay('2026-11-28', SZSE, 7)).toBe('2026-11-28');
    expect(previousNonTradingDay('2026-11-27', SZSE, 7)).toBe('2026-11-22');
  });

  it('公告 provenance：URL/发布日期/抓取时间/SHA256 可复核，SSE 2026 已 VERIFIED', () => {
    expect(provenance.fetchedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(provenance.announcements).toHaveLength(22);
    for (const record of provenance.announcements) {
      expect(record.url).toMatch(/^https:\/\/(www|big5|investor)\.(sse\.com\.cn|szse\.cn)\//);
      expect(record.status).toBe('VERIFIED');
      expect(record.httpStatus).toBe(200);
      expect(record.publishDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(record.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(record.bytes).toBeGreaterThan(0);
      const raw = readFileSync(new URL(record.rawFile as string, FIXTURE_DIR));
      expect(raw.length).toBe(record.bytes);
      expect(createHash('sha256').update(raw).digest('hex')).toBe(record.sha256);
    }
    // 22 条中不存在任何 MISSING 记录，SSE 2026 不得再以 404/MISSING 存在
    expect(provenance.announcements.filter((record) => record.status === 'MISSING')).toEqual([]);
    expect(provenance.announcements).toContainEqual(expect.objectContaining({
      exchange: 'SSE',
      year: 2026,
      kind: 'annual',
      status: 'VERIFIED',
      httpStatus: 200,
      publishDate: '2025-12-22',
      rawFile: 'raw/sse-2026.html',
    }));
    // 主公告在 announcement/general；10802510 属于 dealinstruc/closed，不得混拼
    expect(provenance.announcements).toContainEqual(expect.objectContaining({
      exchange: 'SSE',
      year: 2026,
      url: 'https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml',
    }));
    expect(provenance.coverage.SSE).toMatchObject({ start: '2018-01-01', end: '2026-12-31', missingYears: [] });
    expect(provenance.coverage.SZSE).toMatchObject({ start: '2018-01-01', end: '2026-12-31', missingYears: [] });
  });
});
