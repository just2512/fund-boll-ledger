import { describe, expect, it } from 'vitest';
import {
  formatIsoDateDay,
  isIsoDate,
  mondayEpochDay,
  monthIndexOfIsoDate,
  parseIsoDateDay,
} from './iso-date';

/** The legacy validation used across the scanner before the arithmetic helpers. */
function legacyIsValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function legacyWeekKey(date: string): string {
  const parsed = new Date(date + 'T00:00:00.000Z');
  const daysSinceMonday = (parsed.getUTCDay() + 6) % 7;
  parsed.setUTCDate(parsed.getUTCDate() - daysSinceMonday);
  return parsed.toISOString().slice(0, 10);
}

describe('iso-date arithmetic helpers', () => {
  it('matches the legacy Date validator for valid dates across centuries', () => {
    const start = Date.parse('1900-01-01T00:00:00.000Z');
    const end = Date.parse('2100-12-31T00:00:00.000Z');
    // Sampled weekly across two centuries plus explicit month/leap/century boundaries.
    for (let ms = start; ms <= end; ms += 7 * 86_400_000) {
      const date = new Date(ms).toISOString().slice(0, 10);
      expect(isIsoDate(date), date).toBe(legacyIsValidIsoDate(date));
      expect(formatIsoDateDay(parseIsoDateDay(date)!), date).toBe(date);
      expect(formatIsoDateDay(mondayEpochDay(parseIsoDateDay(date)!))).toBe(legacyWeekKey(date));
      expect(monthIndexOfIsoDate(date)).toBe(Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)));
    }
    for (const date of [
      '1900-01-01', '1900-02-28', '1900-03-01', '1900-12-31',
      '1999-12-31', '2000-01-01', '2000-02-28', '2000-02-29', '2000-03-01',
      '2024-02-28', '2024-02-29', '2024-03-01', '2099-12-31', '2100-01-01', '2100-12-31',
    ]) {
      expect(isIsoDate(date), date).toBe(legacyIsValidIsoDate(date));
      expect(formatIsoDateDay(parseIsoDateDay(date)!), date).toBe(date);
      expect(formatIsoDateDay(mondayEpochDay(parseIsoDateDay(date)!))).toBe(legacyWeekKey(date));
      expect(monthIndexOfIsoDate(date)).toBe(Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)));
    }
  });

  it('rejects malformed and impossible dates exactly like the legacy validator', () => {
    const cases = [
      '', '2026-1-01', '2026/01/01', '2026-13-01', '2026-00-10', '2026-02-29', '2024-02-30',
      '2026-04-31', '2026-12-00', '2026-12-32', 'abcd-12-01', '2026-01-01T00:00:00Z', ' 2026-01-01',
      null, undefined, 20260101,
    ];
    for (const value of cases) {
      expect(isIsoDate(value), String(value)).toBe(false);
      expect(parseIsoDateDay(value), String(value)).toBeUndefined();
    }
    expect(isIsoDate('2024-02-29')).toBe(true);
    expect(isIsoDate('2000-02-29')).toBe(true);
    expect(isIsoDate('1900-02-29')).toBe(false);
  });

  it('handles epoch-day arithmetic around month, year and Monday boundaries', () => {
    const date = '2026-12-14';
    const day = parseIsoDateDay(date)!;
    expect(formatIsoDateDay(day - 1)).toBe('2026-12-13');
    expect(formatIsoDateDay(day + 1)).toBe('2026-12-15');
    expect(formatIsoDateDay(parseIsoDateDay('2024-03-01')! - 1)).toBe('2024-02-29');
    expect(formatIsoDateDay(parseIsoDateDay('2025-01-01')! - 1)).toBe('2024-12-31');
    // 1970-01-01 was a Thursday; its ISO week starts on Monday 1969-12-29.
    expect(formatIsoDateDay(mondayEpochDay(0))).toBe('1969-12-29');
    expect(formatIsoDateDay(mondayEpochDay(parseIsoDateDay('2026-12-13')!))).toBe('2026-12-07');
    expect(formatIsoDateDay(mondayEpochDay(parseIsoDateDay('2026-12-14')!))).toBe('2026-12-14');
  });
});
