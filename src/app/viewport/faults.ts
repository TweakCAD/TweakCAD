/** Where the feature a panel previews could not build, as the keys the viewport draws red. */
import type { Doc } from '@tweakcad/editor';
import type { Display, Key } from '@tweakcad/worker/src/v2/service/types';
import type { PanelRequest } from '../appState';
import { findFeature } from '../features';

/**
 * The entities the pause of the panel's feature names, while the display is
 * that panel's preview: the feature it edits, or, for a new one, the feature
 * the document does not hold yet. Nothing otherwise.
 */
export function panelFaults(display: Display | null, candidate: boolean, panel: PanelRequest | null, doc: Doc): Key[] {
  if (!display || !candidate || !panel) return [];
  const ours = (feature: string) =>
    panel.feature !== undefined ? feature === panel.feature : findFeature(doc, feature) === undefined;
  return display.pauses.filter((p) => ours(p.feature)).flatMap((p) => p.entities ?? []);
}
