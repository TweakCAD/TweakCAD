/**
 * React subscription to the theme showing now (`app/theme/theme.ts`), for
 * what draws its own colours rather than through CSS variables: the 3D
 * view and the orientation cube.
 */
import { useSyncExternalStore } from 'react';
import { currentTheme, subscribeTheme, type Theme } from '../app/theme/theme';

export function useTheme(): Theme {
  return useSyncExternalStore(subscribeTheme, currentTheme, currentTheme);
}
