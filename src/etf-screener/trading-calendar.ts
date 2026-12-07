/** ETF 扫描器 —— A 股交易日历纯函数核心（P3 确认 / P8 调度共用，§6.2 / §13）。
 *
 * 只做「某日是否交易日」的判定机制：周末默认休市，但调休补班交易日可翻转为开市；
 * 工作日默认开市，但法定假期可翻转为休市。实际节假日 / 补班日期集合须由交易日历数据源注入
 * （上游数据源未核验前，调用方不得用空集合冒充「全年无假日」）。
 */

export interface TradingCalendar {
  /** 法定假期工作日（YYYY-MM-DD，这些日休市）。 */
  holidays: ReadonlySet<string>;
  /** 调休补班交易日（YYYY-MM-DD，这些周末开市）。 */
  makeupDays: ReadonlySet<string>;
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

/** 判定某日（YYYY-MM-DD）是否交易日。日期非法或不在任何集合且周末 → false。 */
export function isTradingDay(date: string, calendar: TradingCalendar): boolean {
  if (!isValidDate(date)) return false;
  if (isWeekend(date)) return calendar.makeupDays.has(date); // 周末仅当补班
  return !calendar.holidays.has(date); // 工作日仅当非法定假
}

/** 在交易日历上向前（含当日）找最近一个非交易日，用于 P8 收盘后确认窗口。无历史时返回 undefined。 */
export function previousNonTradingDay(date: string, calendar: TradingCalendar, lookbackDays: number): string | undefined {
  if (!isValidDate(date) || !Number.isInteger(lookbackDays) || lookbackDays < 0) return undefined;
  const d = new Date(date + 'T00:00:00.000Z');
  for (let i = 0; i <= lookbackDays; i += 1) {
    const cur = d.toISOString().slice(0, 10);
    if (!isTradingDay(cur, calendar)) return cur;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return undefined;
}