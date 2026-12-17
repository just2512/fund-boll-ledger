/** ETF 扫描器 —— A 股交易日历纯函数核心（P3 确认 / P8 调度共用，§6.2 / §13）。
 *
 * 数据来自沪深交易所官方年度休市公告（原始字节与 SHA256 见
 * `__fixtures__/p3-calendar/provenance.json`）。两所 2018-2025 的休市区间完全一致；
 * 2026 年两所各自发布年度公告，SSE 与 SZSE 使用独立常量与独立 provenance，
 * 即使日期恰好相同也不互相引用。
 *
 * 交易所从不在周末开市：社会调休上班日不是交易日，因此不保留任何 makeupDays。
 * 周末结构性休市；工作日仅在已核验覆盖区间内按公告休市集合判定。
 */

export type TradingExchange = 'SSE' | 'SZSE';

export interface CalendarCoverage {
  /** 已核验覆盖起点（含）。 */
  start: string;
  /** 已核验覆盖终点（含）。 */
  end: string;
}

export interface TradingCalendar {
  exchange: TradingExchange;
  /** 交易所公告的休市日期（含落在周末的公告日期；周末本身结构性休市）。 */
  holidays: ReadonlySet<string>;
  /** 官方公告已核验的连续日期区间。区间外工作日为 UNKNOWN。 */
  coverage: readonly CalendarCoverage[];
  /** 未取得/无法验证公告的年份；这些年份不得用于判定。 */
  missingYears: readonly number[];
}

type DateRange = readonly [start: string, end: string];

/** 2018-2025 沪深交易所公告休市区间（两所一致，含元旦/春节/清明/劳动/端午/中秋/国庆）。 */
const BASE_CLOSED_RANGES: readonly DateRange[] = [
  // 2018（上证公告〔2017〕26 号 / 深交所 2017-12-22）
  ['2018-01-01', '2018-01-01'],
  ['2018-02-15', '2018-02-21'],
  ['2018-04-05', '2018-04-07'],
  ['2018-04-29', '2018-05-01'],
  ['2018-06-16', '2018-06-18'],
  ['2018-09-22', '2018-09-24'],
  ['2018-10-01', '2018-10-07'],
  // 2019（含修订：劳动节 5/1-5/4）
  ['2018-12-30', '2019-01-01'],
  ['2019-02-04', '2019-02-10'],
  ['2019-04-05', '2019-04-07'],
  ['2019-05-01', '2019-05-04'],
  ['2019-06-07', '2019-06-09'],
  ['2019-09-13', '2019-09-15'],
  ['2019-10-01', '2019-10-07'],
  // 2020（含修订：春节延长至 2/2，2/3 开市）
  ['2020-01-01', '2020-01-01'],
  ['2020-01-24', '2020-02-02'],
  ['2020-04-04', '2020-04-06'],
  ['2020-05-01', '2020-05-05'],
  ['2020-06-25', '2020-06-27'],
  ['2020-10-01', '2020-10-08'],
  // 2021
  ['2021-01-01', '2021-01-03'],
  ['2021-02-11', '2021-02-17'],
  ['2021-04-03', '2021-04-05'],
  ['2021-05-01', '2021-05-05'],
  ['2021-06-12', '2021-06-14'],
  ['2021-09-19', '2021-09-21'],
  ['2021-10-01', '2021-10-07'],
  // 2022
  ['2022-01-01', '2022-01-03'],
  ['2022-01-31', '2022-02-06'],
  ['2022-04-03', '2022-04-05'],
  ['2022-04-30', '2022-05-04'],
  ['2022-06-03', '2022-06-05'],
  ['2022-09-10', '2022-09-12'],
  ['2022-10-01', '2022-10-07'],
  // 2023
  ['2022-12-31', '2023-01-02'],
  ['2023-01-21', '2023-01-27'],
  ['2023-04-05', '2023-04-05'],
  ['2023-04-29', '2023-05-03'],
  ['2023-06-22', '2023-06-24'],
  ['2023-09-29', '2023-10-06'],
  // 2024
  ['2023-12-30', '2024-01-01'],
  ['2024-02-09', '2024-02-17'],
  ['2024-04-04', '2024-04-06'],
  ['2024-05-01', '2024-05-05'],
  ['2024-06-10', '2024-06-10'],
  ['2024-09-15', '2024-09-17'],
  ['2024-10-01', '2024-10-07'],
  // 2025
  ['2025-01-01', '2025-01-01'],
  ['2025-01-28', '2025-02-04'],
  ['2025-04-04', '2025-04-06'],
  ['2025-05-01', '2025-05-05'],
  ['2025-05-31', '2025-06-02'],
  ['2025-10-01', '2025-10-08'],
];

/** SSE 2026 年度公告（上证公告〔2025〕45号，2025-12-22）休市区间。
 * 逐项取自公告正文；与 SZSE 2026 日期恰好相同，但为独立常量、独立来源，
 * 不得引用 SZSE 常量充当 SSE 证据。
 * 元旦 1/1-1/3（1/4 周日为周末）；春节 2/15-2/23（2/14、2/28 周六为周末）；
 * 清明 4/4-4/6；劳动 5/1-5/5（5/9 周六为周末）；端午 6/19-6/21；
 * 中秋 9/25-9/27；国庆 10/1-10/7（9/20 周日、10/10 周六为周末）。
 */
const SSE_2026_CLOSED_RANGES: readonly DateRange[] = [
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
];

/** SZSE 2026 年度公告（2025-12-22）休市区间；与 SSE 各自独立核验。 */
const SZSE_2026_CLOSED_RANGES: readonly DateRange[] = [
  ['2026-01-01', '2026-01-03'],
  ['2026-02-15', '2026-02-23'],
  ['2026-04-04', '2026-04-06'],
  ['2026-05-01', '2026-05-05'],
  ['2026-06-19', '2026-06-21'],
  ['2026-09-25', '2026-09-27'],
  ['2026-10-01', '2026-10-07'],
];

const FULL_COVERAGE: readonly CalendarCoverage[] = [{ start: '2018-01-01', end: '2026-12-31' }];

function expandClosedRanges(ranges: readonly DateRange[]): ReadonlySet<string> {
  const days = new Set<string>();
  for (const [start, end] of ranges) {
    const cursor = new Date(`${start}T00:00:00.000Z`);
    const endMs = Date.parse(`${end}T00:00:00.000Z`);
    while (cursor.getTime() <= endMs) {
      days.add(cursor.toISOString().slice(0, 10));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
  }
  return days;
}

/** 上交所日历：2018-2026 全部年度公告已核验（含 2026 上证公告〔2025〕45号）。 */
export const SSE_TRADING_CALENDAR: TradingCalendar = {
  exchange: 'SSE',
  holidays: expandClosedRanges([...BASE_CLOSED_RANGES, ...SSE_2026_CLOSED_RANGES]),
  coverage: FULL_COVERAGE,
  missingYears: [],
};

/** 深交所日历：2018-2026 全部年度公告已核验。 */
export const SZSE_TRADING_CALENDAR: TradingCalendar = {
  exchange: 'SZSE',
  holidays: expandClosedRanges([...BASE_CLOSED_RANGES, ...SZSE_2026_CLOSED_RANGES]),
  coverage: FULL_COVERAGE,
  missingYears: [],
};

/** 默认日历：覆盖完整 2018-2026 的深交所官方安排（沪深历史区间与 2026 安排各自独立核验）。 */
export const DEFAULT_TRADING_CALENDAR: TradingCalendar = SZSE_TRADING_CALENDAR;

export function calendarForExchange(exchange: 'SH' | 'SZ' | TradingExchange): TradingCalendar {
  return exchange === 'SH' || exchange === 'SSE' ? SSE_TRADING_CALENDAR : SZSE_TRADING_CALENDAR;
}

function isValidDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(date + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function isWeekend(date: string): boolean {
  const d = new Date(date + 'T00:00:00.000Z');
  const day = d.getUTCDay();
  return day === 0 || day === 6;
}

/** 某日是否落在官方公告已核验的连续覆盖区间内。 */
export function isCalendarCovered(date: string, calendar: TradingCalendar): boolean {
  if (!isValidDate(date)) return false;
  return calendar.coverage.some((range) => date >= range.start && date <= range.end);
}

/** 判定某日（YYYY-MM-DD）是否交易日。
 *
 * - 非法日期 / 周末 → false（结构上不可能是交易日）；
 * - 已核验覆盖区间内的工作日 → 公告休市集合取反；
 * - 覆盖区间外的工作日 → undefined（UNKNOWN，不得默认开市）。
 */
export function isTradingDay(date: string, calendar: TradingCalendar): boolean | undefined {
  if (!isValidDate(date)) return false;
  if (isWeekend(date)) return false;
  if (!isCalendarCovered(date, calendar)) return undefined;
  return !calendar.holidays.has(date);
}

export interface MissingTradingDays {
  /** (afterDate, throughDate] 内已核验开市但缺少 K 线的日期，升序。 */
  days: string[];
  /** 区间是否完全落在已核验覆盖内；false 时不得宣称缺 K。 */
  coverageComplete: boolean;
}

/** 在（afterDate, throughDate] 内查找已核验开市日但数据缺失的日期。
 *
 * 任一日不在覆盖内即 coverageComplete=false，调用方不得据此断言数据缺失。
 */
export function findMissingTradingDays(
  afterDate: string | undefined,
  throughDate: string,
  calendar: TradingCalendar,
  presentDates: ReadonlySet<string>,
): MissingTradingDays {
  if (!isValidDate(throughDate) || !isCalendarCovered(throughDate, calendar)) {
    return { days: [], coverageComplete: false };
  }
  const start = afterDate && isValidDate(afterDate)
    ? new Date(Date.parse(`${afterDate}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10)
    : throughDate;
  if (start > throughDate) return { days: [], coverageComplete: true };

  const cursor = new Date(`${start}T00:00:00.000Z`);
  const endMs = Date.parse(`${throughDate}T00:00:00.000Z`);
  const days: string[] = [];
  while (cursor.getTime() <= endMs) {
    const current = cursor.toISOString().slice(0, 10);
    if (!isCalendarCovered(current, calendar)) return { days: [], coverageComplete: false };
    if (isTradingDay(current, calendar) === true && !presentDates.has(current)) days.push(current);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return { days, coverageComplete: true };
}

/** 在交易日历上向前（含当日）找最近一个非交易日，用于 P8 收盘后确认窗口。
 * 日期非法、回看范围非法或遇到未核验覆盖 → undefined。
 */
export function previousNonTradingDay(date: string, calendar: TradingCalendar, lookbackDays: number): string | undefined {
  if (!isValidDate(date) || !Number.isInteger(lookbackDays) || lookbackDays < 0) return undefined;
  const d = new Date(date + 'T00:00:00.000Z');
  for (let i = 0; i <= lookbackDays; i += 1) {
    const cur = d.toISOString().slice(0, 10);
    const trading = isTradingDay(cur, calendar);
    if (trading === undefined) return undefined;
    if (!trading) return cur;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return undefined;
}
