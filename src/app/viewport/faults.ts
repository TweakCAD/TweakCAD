/** Where features could not build, as the keys the viewport draws red. */
import type { Doc } from '@tweakcad/editor';
import type { Display, Key } from '@tweakcad/worker/src/v2/service/types';
import type { PanelRequest } from '../appState';
import { findFeature } from '../features';

/**
 * The entities the viewport draws red. While a panel is open, those the pause
 * of its feature names once the display is that panel's preview: the feature
 * it edits, or, for a new one, the feature the document does not hold yet;
 * nothing before. With no panel open, those every pause of the display names,
 * so a paused feature still shows where it failed after its panel closes.
 */
export function faultsShown(display: Display | null, candidate: boolean, panel: PanelRequest | null, doc: Doc): Key[] {
  if (!display) return [];
  if (!panel) return display.pauses.flatMap((p) => p.entities ?? []);
  if (!candidate) return [];
  const ours = (feature: string) =>
    panel.feature !== undefined ? feature === panel.feature : findFeature(doc, feature) === undefined;
  return display.pauses.filter((p) => ours(p.feature)).flatMap((p) => p.entities ?? []);
}
