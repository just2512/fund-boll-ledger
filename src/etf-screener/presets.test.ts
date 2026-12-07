import { describe, expect, it } from 'vitest';
import { validateFilterConfig } from './filter';
import { applyLooseMonthlyPreset, emptyFilterConfig } from './presets';

describe('月线宽松 60 预设（P0）', () => {
  it('将月/周/日门槛设置为 60/160/160 并保留当前容差与周期间组合', () => {
    const current = emptyFilterConfig();
    current.periodCombine = 'or';
    current.tolerance.value = 2e-4;

    const preset = applyLooseMonthlyPreset(current);

    expect(preset).toMatchObject({
      schemaVersion: 2,
      periodCombine: 'or',
      monthly: { enabled: true, minBars: 60, combine: 'and' },
      weekly: { enabled: true, minBars: 160, combine: 'and' },
      daily: { enabled: true, minBars: 160, combine: 'and' },
      tolerance: { version: 'tolerance-v1', mode: 'relative-to-close', value: 2e-4 },
    });
    expect(preset.monthly.rules).toHaveLength(1);
    expect(preset.weekly.rules).toEqual(preset.monthly.rules);
    expect(preset.daily.rules).toEqual(preset.monthly.rules);
    expect(preset.weekly.rules[0]).not.toBe(preset.monthly.rules[0]);
    expect(preset.daily.rules[0]).not.toBe(preset.monthly.rules[0]);
    expect(validateFilterConfig(preset)).toEqual([]);
  });

  it('只生成新配置，不修改当前配置对象', () => {
    const current = emptyFilterConfig();
    const preset = applyLooseMonthlyPreset(current);

    expect(current.monthly).toMatchObject({ enabled: false, minBars: 0, rules: [] });
    expect(current.weekly).toMatchObject({ enabled: false, minBars: 0, rules: [] });
    expect(current.daily).toMatchObject({ enabled: false, minBars: 0, rules: [] });
    expect(preset).not.toBe(current);
    expect(preset.monthly).not.toBe(current.monthly);
    expect(preset.monthly.rules).not.toBe(current.monthly.rules);
  });
});
