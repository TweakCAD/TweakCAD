/**
 * The Draft panel: the plane the faces are pulled from (a default plane by
 * its toggles, or a construction plane or flat face picked), the faces to
 * tilt, Flip for the pull direction, and the angle, with a live preview.
 * A face clicked again, or its outline where the preview has moved it, is
 * dropped; with Tangent chain on, a face brings the faces tangent to it.
 */
import { useState } from 'react';
import { DraftIcon } from '../../icons/cadIcons.tsx';
import type { Json } from '@tweakcad/editor';
import type { PanelProps } from '../AppShell';
import type { SelectionItem } from '../selection';
import type { AppServices } from '../services';
import type { ViewportPointer } from '../viewport/Viewport';
import { recordOf } from './beforeState';
import { toggled } from './BodyPanels';
import { buildDraft, newDraftForm, planePick, readDraft, type DraftForm } from './draft';
import { at, sameReference, type FeatureTarget, type PickedRef } from './feature';
import { Actions, Check, ErrorLine, ExprField, Note, PanelCard, PickList, Row, Toggles } from './panelKit';
import { inOtherPart, kindOf, OWN_GEOMETRY, pickFor, shownConstruction } from './picks';
import {
  useClicks,
  useFeaturePanel,
  usePickOutlines,
  usePicking,
  useShownPicks,
  useTreeClicks,
  type PanelSpec,
} from './usePanel';
import { H } from '../theme/hues';

const SPEC: PanelSpec<DraftForm> = {
  type: 'core.draft',
  baseName: 'Draft',
  create: newDraftForm,
  read: readDraft,
  build: buildDraft,
};

/** The Draft panel's Tangent chain setting, kept from one opening to the next; on until it is turned off. */
export const draftChainSetting = { on: true };

type PlaneName = 'xy' | 'xz' | 'yz';

export const PLANES: { id: PlaneName; label: string }[] = [
  { id: 'xy', label: 'XY' },
  { id: 'xz', label: 'XZ' },
  { id: 'yz', label: 'YZ' },
];

/** What a plane pick may land on, and what a face pick may. */
export const PLANE_PICKING = { kinds: ['standard', 'construction', 'face'], standardPlanes: true } as const;
const FACE_PICKING = { kinds: ['face'], standardPlanes: false } as const;

/**
 * The plane a click names, as a reference picked in the state before the
 * feature: a default plane, a construction plane (or its browser row) or a
 * flat face. A hint for anything else; null when the pick does not resolve.
 */
export async function planeAt(
  services: AppServices,
  target: FeatureTarget,
  item: SelectionItem,
): Promise<PickedRef | { hint: string } | null> {
  const display = services.display.getState().display;
  const shown = shownConstruction(display, item);
  const kind = kindOf(display, shown);
  if (kind === 'face' && 'key' in shown && (await services.client.properties(shown.key))?.measures.surface !== 'plane')
    return { hint: 'This face is not flat' };
  if (kind !== 'standard' && kind !== 'plane' && kind !== 'face') return { hint: 'Pick a plane or a flat face' };
  const picked = await pickFor(services, target, shown);
  return picked && planePick(picked.reference, picked.label);
}

/**
 * The faces a click on a face adds: the face, and with `chain` the faces
 * tangent to it on its body just before the feature. Null when the face is
 * not there before the feature (one the draft itself made).
 */
export async function draftFacePick(
  services: AppServices,
  target: FeatureTarget,
  item: SelectionItem,
  chain: boolean,
): Promise<{ face: PickedRef; chained: PickedRef[] } | null> {
  const face = await pickFor(services, target, item);
  if (!face) return null;
  const chained: PickedRef[] = [];
  const record = recordOf(face.reference);
  const chainBefore = services.client.tangentChainBefore?.bind(services.client);
  if (chain && record && chainBefore) {
    for (const p of await chainBefore({ part: target.part, feature: target.feature }, record))
      chained.push({ reference: p.reference as unknown as Json, names: p.names as unknown as Json, label: face.label });
  }
  return { face, chained };
}

/** `faces` with `picked` dropped when it is there, otherwise with it and the rest of its chain added. */
export function toggledFaces(faces: readonly PickedRef[], picked: PickedRef, chain: readonly PickedRef[]): PickedRef[] {
  if (faces.some((f) => sameReference(f.reference, picked.reference))) return toggled(faces, picked);
  const out = [...faces, picked];
  for (const c of chain) if (!out.some((f) => sameReference(f.reference, c.reference))) out.push(c);
  return out;
}

export function DraftPanel(props: PanelProps) {
  const { services, viewport, close } = props;
  const panel = useFeaturePanel(props, SPEC);
  const [armed, setArmed] = useState<'plane' | 'faces'>(() => (panel?.form.plane ? 'faces' : 'plane'));
  const [hint, setHint] = useState<string | null>(null);
  const [chain, setChainState] = useState(draftChainSetting.on);
  const setChain = (on: boolean) => {
    draftChainSetting.on = on;
    setChainState(on);
  };
  usePicking(services, armed === 'plane' ? PLANE_PICKING : FACE_PICKING);
  const form = panel?.form;
  const faceRefs = (form?.faces ?? []).map((f) => f.reference);
  useShownPicks(services, panel?.target.part ?? null, [...faceRefs, ...(form?.plane ? [form.plane.reference] : [])]);
  const outlineAt = usePickOutlines(services, viewport, panel?.target ?? null, faceRefs);

  const takePlane = (item: SelectionItem) => {
    if (!panel) return;
    void planeAt(services, panel.target, item).then((r) => {
      if (!r) return;
      if ('hint' in r) {
        setHint(r.hint);
        return;
      }
      setHint(null);
      panel.update({ plane: r });
      setArmed('faces');
    });
  };
  const onClick = (item: SelectionItem | null, e?: ViewportPointer) => {
    if (!panel) return;
    const dropped = e && armed === 'faces' ? outlineAt(e) : null;
    if (dropped) {
      setHint(null);
      panel.update((f) => ({ faces: f.faces.filter((x) => !sameReference(x.reference, dropped)) }));
      return;
    }
    if (!item || 'feature' in item) return;
    // A default plane clicked in the browser is the plane, whichever list is armed.
    if (armed === 'plane' || 'standard' in item) {
      takePlane(item);
      return;
    }
    if (kindOf(services.display.getState().display, item) !== 'face') return;
    if (inOtherPart(item)) {
      setHint(OWN_GEOMETRY);
      return;
    }
    void draftFacePick(services, panel.target, item, chain).then((picked) => {
      if (!picked) {
        setHint('That face is made by this draft; pick another');
        return;
      }
      setHint(null);
      panel.update((f) => ({ faces: toggledFaces(f.faces, picked.face, picked.chained) }));
    });
  };
  useClicks(services, viewport, onClick);
  useTreeClicks(services, (item) => {
    if ('standard' in item || ('feature' in item && armed === 'plane')) takePlane(item);
  });

  if (!panel || !form) return null;
  const standard = form.plane ? at(form.plane.reference, 'standard', 'name') : undefined;
  const picked = form.plane && standard === undefined ? [form.plane] : [];
  return (
    <PanelCard title="Draft" icon={<DraftIcon size={14} color={H.slate} />} onClose={close}>
      <Row label="Pull from">
        <Toggles
          value={(typeof standard === 'string' ? standard : '') as PlaneName}
          options={PLANES}
          onChange={(name) => {
            panel.update({ plane: planePick({ standard: { name } }) });
            setArmed('faces');
          }}
        />
      </Row>
      <PickList
        label="Or a plane or face"
        single
        items={picked}
        armed={armed === 'plane'}
        onArm={() => setArmed('plane')}
        onRemove={() => panel.update({ plane: null })}
        empty="Click a construction plane or a flat face"
      />
      <PickList
        label="Faces"
        items={form.faces}
        armed={armed === 'faces'}
        onArm={() => setArmed('faces')}
        onRemove={(i) => panel.update((f) => ({ faces: f.faces.filter((_, j) => j !== i) }))}
        empty="Click the faces to draft"
      />
      <Check label="Tangent chain" checked={chain} onChange={setChain} />
      <Note message={hint} />
      <Check
        label="Flip pull direction"
        checked={form.flip}
        bound={panel.values.boundText(['pull', 'normal', 'reversed'], form.flip)}
        onChange={(flip) => panel.update({ flip })}
      />
      <ExprField
        label="Angle"
        value={form.angle}
        unit="°"
        onChange={(angle) => panel.update({ angle })}
        onEnter={panel.confirm}
        invalid={panel.error !== null}
        autoFocus
      />
      <ErrorLine message={panel.error} />
      <Actions onCancel={close} onOk={panel.confirm} blocked={panel.blocked} />
    </PanelCard>
  );
}
