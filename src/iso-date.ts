/** Fast calendar-date helpers for YYYY-MM-DD fields. Pure arithmetic, no Date allocation. */

function digit(value: string, index: number): number {
  const code = value.charCodeAt(index);
  return code >= 48 && code <= 57 ? code - 48 : -1;
}

/** Days since 1970-01-01 for a valid proleptic Gregorian date, or undefined. */
export function parseIsoDateDay(value: unknown): number | undefined {
  if (typeof value !== 'string' || value.length !== 10 || value[4] !== '-' || value[7] !== '-') return undefined;
  const d0 = digit(value, 0);
  const d1 = digit(value, 1);
  const d2 = digit(value, 2);
  const d3 = digit(value, 3);
  const m0 = digit(value, 5);
  const m1 = digit(value, 6);
  const d4 = digit(value, 8);
  const d5 = digit(value, 9);
  if ((d0 | d1 | d2 | d3 | m0 | m1 | d4 | d5) < 0) return undefined;
  const year = d0 * 1000 + d1 * 100 + d2 * 10 + d3;
  const month = m0 * 10 + m1;
  const day = d4 * 10 + d5;
  if (month < 1 || month > 12 || day < 1) return undefined;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = month === 2 ? (leap ? 29 : 28)
    : month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
  if (day > daysInMonth) return undefined;

  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

export function isIsoDate(value: unknown): value is string {
  return parseIsoDateDay(value) !== undefined;
}

export function formatIsoDateDay(days: number): string {
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = y + (month <= 2 ? 1 : 0);
  const yyyy = String(year).padStart(4, '0');
  const mm = month < 10 ? '0' + month : String(month);
  const dd = day < 10 ? '0' + day : String(day);
  return `${yyyy}-${mm}-${dd}`;
}

/** Epoch-day number of the Monday (ISO week start) containing `days`. */
export function mondayEpochDay(days: number): number {
  const mondayIndex = (((days + 3) % 7) + 7) % 7;
  return days - mondayIndex;
}

/** Calendar month index (year * 12 + month) for a validated YYYY-MM-DD string. */
export function monthIndexOfIsoDate(date: string): number {
  const year = digit(date, 0) * 1000 + digit(date, 1) * 100 + digit(date, 2) * 10 + digit(date, 3);
  const month = digit(date, 5) * 10 + digit(date, 6);
  return year * 12 + month;
}
