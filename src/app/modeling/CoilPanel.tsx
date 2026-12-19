/**
 * The Coil panel: the plane the coil stands on (a default plane by its
 * toggles, or a construction plane or flat face picked) and the centre it
 * winds about (the origin, or a point or circular edge picked), Flip, the
 * diameter, which two of turns, height and pitch give it, the hand, the
 * section and its size, and the operation, with a live preview.
 */
import { useState } from 'react';
import { CoilIcon } from '../../icons/cadIcons.tsx';
import type { PanelProps } from '../AppShell';
import { bodiesOf } from '../features';
import type { SelectionItem } from '../selection';
import type { AppServices } from '../services';
import {
  buildCoil,
  newCoilForm,
  readCoil,
  withCoilType,
  type CoilForm,
  type CoilSection,
  type CoilType,
  type Hand,
} from './coil';
import { planePick } from './draft';
import { PLANE_PICKING, PLANES, planeAt } from './DraftPanel';
import { at, type FeatureTarget, type PickedRef } from './feature';
import {
  Actions,
  Check,
  ErrorLine,
  ExprField,
  Note,
  PanelCard,
  PickList,
  Row,
  Select,
  ToggleRow,
  Toggles,
} from './panelKit';
import { inOtherPart, kindOf, OWN_GEOMETRY, pickFor, shownConstruction } from './picks';
import { OPERATION_OPTIONS } from './RevolvePanel';
import { TARGET_PICKING, TargetBodies, toggleTarget } from './TargetBodies';
import { useClicks, useFeaturePanel, usePicking, useShownPicks, useTreeClicks, type PanelSpec } from './usePanel';
import { H } from '../theme/hues';

const SPEC: PanelSpec<CoilForm> = {
  type: 'core.coil',
  baseName: 'Coil',
  create: (services, part) => newCoilForm(bodiesOf(services.display.getState().display, part).length > 0),
  read: readCoil,
  build: buildCoil,
};

export const COIL_TYPES: { id: CoilType; label: string }[] = [
  { id: 'turnsHeight', label: 'Turns and height' },
  { id: 'turnsPitch', label: 'Turns and pitch' },
  { id: 'heightPitch', label: 'Height and pitch' },
];

export const SECTIONS: { id: CoilSection; label: string }[] = [
  { id: 'round', label: 'Round' },
  { id: 'square', label: 'Square' },
  { id: 'triangleExternal', label: 'Triangular (external)' },
  { id: 'triangleInternal', label: 'Triangular (internal)' },
];

const HANDS: { id: Hand; label: string }[] = [
  { id: 'right', label: 'Right hand' },
  { id: 'left', label: 'Left hand' },
];

const CENTRE_PICKING = {
  kinds: ['sketchPoint', 'constructionPoint', 'edge', 'vertex'],
  standardPlanes: false,
} as const;

/** Which of turns, height and pitch a coil type shows. */
export function coilFields(type: CoilType): ('turns' | 'height' | 'pitch')[] {
  return type === 'turnsHeight'
    ? ['turns', 'height']
    : type === 'turnsPitch'
      ? ['turns', 'pitch']
      : ['height', 'pitch'];
}

/**
 * The centre a click names, picked in the state before the coil: a sketch
 * point, a construction point (or its browser row), a vertex, or a circular
 * edge's centre. A hint for anything else; null when the pick does not resolve.
 */
export async function centreAt(
  services: AppServices,
  target: FeatureTarget,
  item: SelectionItem,
): Promise<PickedRef | { hint: string } | null> {
  const display = services.display.getState().display;
  const shown = shownConstruction(display, item);
  const kind = kindOf(display, shown);
  if (kind === 'edge' && 'key' in shown && (await services.client.properties(shown.key))?.measures.curve !== 'circle')
    return { hint: 'Pick a circular edge, a point or a vertex' };
  if (kind !== 'point' && kind !== 'vertex' && kind !== 'edge')
    return { hint: 'Pick a point, a vertex or a circular edge' };
  if (inOtherPart(shown)) return { hint: OWN_GEOMETRY };
  return pickFor(services, target, shown);
}

export function CoilPanel(props: PanelProps) {
  const { services, viewport, close } = props;
  const panel = useFeaturePanel(props, SPEC);
  const [armed, setArmed] = useState<'plane' | 'centre' | 'targets'>('plane');
  const [hint, setHint] = useState<string | null>(null);
  usePicking(services, armed === 'plane' ? PLANE_PICKING : armed === 'centre' ? CENTRE_PICKING : TARGET_PICKING);
  const form = panel?.form;
  const targetRefs = form && form.operation !== 'new' ? form.targets.map((t) => t.reference) : [];
  useShownPicks(services, panel?.target.part ?? null, [
    ...(form ? [form.plane.reference] : []),
    ...(form?.centre ? [form.centre.reference] : []),
    ...targetRefs,
  ]);

  const take = (item: SelectionItem, add = false) => {
    if (!panel) return;
    const target = panel.target;
    if (armed === 'targets') {
      void toggleTarget(services, target, item, add).then((r) => {
        if ('hint' in r) setHint(r.hint);
        else {
          setHint(null);
          panel.update((f) => ({ targets: r.toggle(f.targets) }));
        }
      });
      return;
    }
    const plane = armed === 'plane' || 'standard' in item;
    void (plane ? planeAt(services, target, item) : centreAt(services, target, item)).then((r) => {
      if (!r) return;
      if ('hint' in r) {
        setHint(r.hint);
        return;
      }
      setHint(null);
      if (plane) {
        panel.update({ plane: r });
        setArmed('centre');
      } else panel.update({ centre: r });
    });
  };
  useClicks(services, viewport, (item) => {
    if (item && !('feature' in item)) take(item);
  });
  // The origin's row is the origin; a default plane's row is the plane; a construction row or a body row is taken as clicked.
  useTreeClicks(services, (item, add) => {
    if (!panel) return;
    if ('datum' in item) {
      if (item.datum === 'origin') {
        setHint(null);
        panel.update({ centre: null });
      }
      return;
    }
    take(item, add);
  });

  if (!panel || !form) return null;
  const standard = at(form.plane.reference, 'standard', 'name');
  const fields = coilFields(form.type);
  const field = (name: 'turns' | 'height' | 'pitch') => (
    <ExprField
      key={name}
      label={name === 'turns' ? 'Turns' : name === 'height' ? 'Height' : 'Pitch'}
      value={form[name]}
      {...(name === 'turns' ? {} : { unit: 'mm' })}
      onChange={(text) =>
        panel.update(name === 'turns' ? { turns: text } : name === 'height' ? { height: text } : { pitch: text })
      }
      onEnter={panel.confirm}
      invalid={panel.errorField === name}
    />
  );
  return (
    <PanelCard title="Coil" icon={<CoilIcon size={14} color={H.teal} />} onClose={close}>
      <Row label="Plane">
        <Toggles
          value={(typeof standard === 'string' ? standard : '') as 'xy' | 'xz' | 'yz'}
          options={PLANES}
          onChange={(name) => {
            panel.update({ plane: planePick({ standard: { name } }) });
            setArmed('centre');
          }}
        />
      </Row>
      <PickList
        label="Or a plane or face"
        single
        items={standard === undefined ? [form.plane] : []}
        armed={armed === 'plane'}
        onArm={() => setArmed('plane')}
        onRemove={() => panel.update({ plane: planePick({ standard: { name: 'xy' } }) })}
        empty="Click a construction plane or a flat face"
      />
      <PickList
        label="Centre"
        single
        items={form.centre ? [form.centre] : []}
        armed={armed === 'centre'}
        onArm={() => setArmed('centre')}
        onRemove={() => panel.update({ centre: null })}
        empty={armed === 'centre' ? 'Origin; click a point or a circular edge' : 'Origin'}
      />
      <Note message={hint} />
      <Check
        label="Flip"
        checked={form.flip}
        bound={panel.values.boundText(['axis', 'through', 'direction', 'normal', 'reversed'], form.flip)}
        onChange={(flip) => panel.update({ flip })}
      />
      <ExprField
        label="Diameter"
        value={form.diameter}
        unit="mm"
        onChange={(diameter) => panel.update({ diameter })}
        onEnter={panel.confirm}
        invalid={panel.errorField === 'diameter'}
        autoFocus
      />
      <Select
        label="Type"
        value={form.type}
        options={COIL_TYPES}
        onChange={(type) => panel.update((f) => withCoilType(f, type))}
      />
      {fields.map(field)}
      <ToggleRow
        label="Direction"
        value={form.hand}
        options={HANDS}
        bound={panel.values.boundText(['handedness'], form.hand)}
        onChange={(hand) => panel.update({ hand })}
      />
      <Select
        label="Section"
        value={form.section}
        options={SECTIONS}
        bound={panel.values.boundText(['section', 'shape', 'kind'], form.section)}
        onChange={(section) => panel.update({ section })}
      />
      <ExprField
        label="Section size"
        value={form.size}
        unit="mm"
        onChange={(size) => panel.update({ size })}
        onEnter={panel.confirm}
        invalid={panel.errorField === 'size'}
      />
      <ToggleRow
        label="Operation"
        value={form.operation}
        options={OPERATION_OPTIONS}
        bound={panel.values.boundText(['operation', 'op'], form.operation)}
        onChange={(operation) => panel.update({ operation })}
      />
      {form.operation !== 'new' && (
        <TargetBodies
          targets={form.targets}
          armed={armed === 'targets'}
          onArm={() => setArmed('targets')}
          onChange={(targets) => panel.update({ targets })}
        />
      )}
      <ErrorLine message={panel.error} />
      <Note message={panel.warning} />
      <Actions onCancel={close} onOk={panel.confirm} blocked={panel.blocked} />
    </PanelCard>
  );
}
