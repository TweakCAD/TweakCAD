/**
 * The editor's colours by role, as CSS variable references for inline
 * styles. The values live in tokens.css, one block per theme; a component
 * writes `T.border`, never a colour literal, so switching the theme
 * restyles it without a render.
 */

const token = (name: string) => `var(--tc-${name})` as const;

export const T = {
  surface: token('surface'),
  surface2: token('surface-2'),
  surface3: token('surface-3'),
  surface4: token('surface-4'),
  canvas: token('canvas'),

  borderSubtle: token('border-subtle'),
  border: token('border'),
  borderStrong: token('border-strong'),
  borderControl: token('border-control'),

  textStrong: token('text-strong'),
  text: token('text'),
  textSecondary: token('text-secondary'),
  textTertiary: token('text-tertiary'),
  textMuted: token('text-muted'),
  textFaint: token('text-faint'),
  textDisabled: token('text-disabled'),

  accent: token('accent'),
  accentHover: token('accent-hover'),
  accentSoft: token('accent-soft'),
  accentFaint: token('accent-faint'),
  accentBorder: token('accent-border'),
  accentBright: token('accent-bright'),
  onAccent: token('on-accent'),

  inverse: token('inverse'),
  inverseHover: token('inverse-hover'),
  onInverse: token('on-inverse'),

  brandInk: token('brand-ink'),
  brand: token('brand'),

  danger: token('danger'),
  dangerStrong: token('danger-strong'),
  dangerSoft: token('danger-soft'),
  dangerSoftHover: token('danger-soft-hover'),
  dangerBorder: token('danger-border'),

  warning: token('warning'),
  warningStrong: token('warning-strong'),
  warningText: token('warning-text'),
  warningSoft: token('warning-soft'),
  warningBorder: token('warning-border'),

  successBright: token('success-bright'),
  success: token('success'),
  successText: token('success-text'),
  successSoft: token('success-soft'),

  shadowWeak: token('shadow-weak'),
  shadow: token('shadow'),
  shadowStrong: token('shadow-strong'),

  backdrop: token('backdrop'),
} as const;

/** `color` at `percent` strength over what lies beneath, for tinted backgrounds of a known colour. */
export function tint(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
}
