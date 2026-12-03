import { describe, expect, it } from 'vitest';
import { resolveTheme } from './theme';

describe('resolveTheme', () => {
  it('shows a theme chosen by name, whatever the computer prefers', () => {
    for (const prefersDark of [false, true]) {
      expect(resolveTheme({ theme: 'light', systemDark: 'navy' }, prefersDark)).toBe('light');
      expect(resolveTheme({ theme: 'graphite', systemDark: 'navy' }, prefersDark)).toBe('graphite');
      expect(resolveTheme({ theme: 'navy', systemDark: 'graphite' }, prefersDark)).toBe('navy');
    }
  });

  it('follows the computer under system: light by day, the chosen dark theme at night', () => {
    expect(resolveTheme({ theme: 'system', systemDark: 'navy' }, false)).toBe('light');
    expect(resolveTheme({ theme: 'system', systemDark: 'navy' }, true)).toBe('navy');
    expect(resolveTheme({ theme: 'system', systemDark: 'graphite' }, true)).toBe('graphite');
  });

  it('falls back to light, and to Graphite at night, for a value it does not know', () => {
    const unknown = { theme: 'sepia', systemDark: 'sepia' } as unknown as Parameters<typeof resolveTheme>[0];
    expect(resolveTheme(unknown, true)).toBe('light');
    expect(resolveTheme({ ...unknown, theme: 'system' }, true)).toBe('graphite');
  });
});
