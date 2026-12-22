/**
 * Derive: another part's, an assembly's or a library component's bodies
 * brought into the active part (11.1), offset, optionally reflected in a
 * default plane for an opposite-hand part, as a new body, joined, cut or
 * intersected; every body of the source, or those of the names chosen.
 */
import { useMemo, useState } from 'react';
import { Copy } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import {
  Actions,
  Check,
  ErrorLine,
  ExprField,
  Note,
  PanelCard,
  PickList,
  Select,
  ToggleRow,
} from '../modeling/panelKit';
import { ComponentParameters } from './ComponentParameters';
import { resolvedFields } from './parameterFields';
import {
  useClicks,
  useFeaturePanel,
  usePicking,
  useShownPicks,
  useTreeClicks,
  type PanelSpec,
} from '../modeling/usePanel';
import { TARGET_PICKING, TargetBodies, toggleTarget } from '../modeling/TargetBodies';
import type { SelectionItem } from '../selection';
import { usePlacementGizmo, type GizmoMode } from '../modeling/usePlacementGizmo';
import { anglesOf, parseTriple, placementOf, quaternionFromAngles, tidy } from './placement';
import { clickedOffset, offsetOf, worldOf } from './facePlacement';
import { usePlaneFrame } from '../modeling/PrimitivePanel';
import { placeOn, shownConstruction } from '../modeling/picks';
import type { ViewportPointer } from '../viewport/Viewport';

/** A gizmo's drag written to a field: to 0.01 mm or 0.01°. */
const dragged = (n: number): string => tidy(Math.round(n * 100) / 100);
import {
  buildDerive,
  componentOfSource,
  deriveSources,
  formParameters,
  sourceJointOrigins,
  newDeriveForm,
  readDerive,
  sourceKey,
  sourceOfKey,
  type DeriveForm,
} from './derive';
import { DeriveBodies } from './DeriveBodies';
import { MateSelect } from './MateSelect';
import { T } from '../theme/tokens';
import { H } from '../theme/hues';

const SPEC: PanelSpec<DeriveForm> = {
  type: 'core.derive',
  baseName: 'Derive',
  create: (services, part) => newDeriveForm(services.editor.document, part, services.editor.newId('inst')),
  read: readDerive,
  build: buildDerive,
};

export function DerivePanel(props: PanelProps) {
  const { services, viewport, close } = props;
  const panel = useFeaturePanel(props, SPEC);
  const [armed, setArmed] = useState<'place' | 'mate' | 'targets' | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const targeting = armed === 'targets' && panel !== null && panel.form.operation !== 'new';
  usePicking(
    services,
    armed === 'place'
      ? { kinds: ['standard', 'construction', 'face'], standardPlanes: true }
      : armed === 'mate'
        ? { kinds: ['face'], standardPlanes: false }
        : targeting
          ? TARGET_PICKING
          : { kinds: [], standardPlanes: false },
  );
  useShownPicks(services, panel?.target.part ?? null, [
    ...(panel?.form.place ? [panel.form.place.reference] : []),
    ...(panel && panel.form.operation !== 'new' ? panel.form.targets.map((t) => t.reference) : []),
  ]);
  const onClick = (item: SelectionItem | null, e?: ViewportPointer) => {
    if (!panel || !item) return;
    if (armed === 'place') {
      // A plane or a flat face: the component stands on it where it was clicked.
      void placeOn(services, panel.target, item).then((r) => {
        if (!r) return;
        if ('hint' in r) {
          setHint(r.hint);
          return;
        }
        const [x, y, z] = clickedOffset(e && viewport ? viewport.planePoint(e.clientX, e.clientY, r.frame) : null);
        setHint(null);
        setArmed(null);
        panel.update({ place: r.place, x, y, z });
      });
      return;
    }
    if (armed === 'mate') {
      // A face of the component's previewed bodies: the frame of the source that meets the placement.
      const sourceReference = services.client.sourceReference;
      if (!('key' in item) || !sourceReference) return;
      void sourceReference
        .call(services.client, { part: panel.target.part, feature: panel.target.feature }, item.key)
        .then((picked) => {
          if (!picked) {
            setHint("Click a face of the component's bodies");
            return;
          }
          setHint(null);
          setArmed(null);
          panel.update({
            mate: { frame: { reference: picked.reference, names: picked.names, label: 'Face of the component' } },
          });
        });
      return;
    }
    if (!targeting) return;
    void toggleTarget(services, panel.target, item).then((r) => {
      if ('hint' in r) setHint(r.hint);
      else {
        setHint(null);
        panel.update((f) => ({ targets: r.toggle(f.targets) }));
      }
    });
  };
  // The gizmo on the derived placement, when its fields read as numbers.
  const [handle, setHandle] = useState<GizmoMode>('translate');
  const position = panel ? parseTriple([panel.form.x, panel.form.y, panel.form.z]) : null;
  const angles = panel && !panel.form.rotation ? parseTriple(panel.form.angles) : null;
  const [planeFrame] = usePlaneFrame(services, panel?.target.part ?? null, panel?.form.place?.reference ?? null);
  const flip = panel?.form.flip ?? false;
  // On a plane the gizmo works in its frame: the fields are the offset on it and the turn before standing up.
  const shown =
    position && angles
      ? panel?.form.place
        ? planeFrame
          ? worldOf(planeFrame, { position, rotation: quaternionFromAngles(...angles) }, flip)
          : null
        : placementOf(position, angles)
      : null;
  const dragging = usePlacementGizmo(viewport, shown, handle, (p) => {
    const local = panel?.form.place && planeFrame ? offsetOf(planeFrame, p, flip) : null;
    const at = local ? local.position : p.position;
    const turned = anglesOf(local ? local.rotation : p.rotation).map(dragged) as [string, string, string];
    panel?.update({ x: dragged(at[0]), y: dragged(at[1]), z: dragged(at[2]), angles: turned });
  });
  useClicks(services, viewport, onClick, dragging);
  // A construction feature's row is the plane, axis or point it shows, taken as a click on it in the view.
  useTreeClicks(services, (item) => onClick(shownConstruction(services.display.getState().display, item)));
  const doc = services.editor.document;
  const source = panel?.form.source ?? null;
  const values = panel?.form.values;
  const rows = panel?.form.rows;
  // The component's public parameters as the form sets them, and what each comes to.
  const fields = useMemo(
    () => formParameters(doc, { source, values: values ?? {}, rows: rows ?? {} }),
    [doc, source, values, rows],
  );
  const target = panel?.target;
  const resolved = useMemo(() => {
    const component = componentOfSource(doc, source);
    // Names in the fields are the host part's, up to the derive.
    const scope = { part: target?.part ?? '', feature: target?.feature ?? '' };
    return component ? resolvedFields(doc, component, fields, scope) : {};
  }, [doc, source, fields, target?.part, target?.feature]);
  if (!panel) return null;
  const { form } = panel;
  const sources = deriveSources(services.editor.document, panel.target.part).map((s) => ({
    id: s.key,
    label: s.label,
  }));
  return (
    <PanelCard
      title="Derive"
      icon={<Copy size={14} color={H.indigo} />}
      onClose={close}
      wide={fields.params.length > 0}
    >
      {sources.length === 0 ? (
        <div style={{ fontSize: 12, color: T.textTertiary }}>There is no other part to derive from yet.</div>
      ) : (
        <Select
          label="From"
          value={sourceKey(form.source)}
          options={sources}
          onChange={(key) =>
            panel.update({ source: sourceOfKey(key), items: { all: {} }, names: {}, rows: {}, values: {}, mate: null })
          }
        />
      )}
      {/* Why the source cannot be taken is said by the list it is chosen in. */}
      <Note message={sources.length > 0 && panel.errorField === 'source' ? panel.error : null} />
      <PickList
        label="Place on"
        single
        items={form.place ? [form.place] : []}
        armed={armed === 'place'}
        onArm={() => setArmed('place')}
        onRemove={() => panel.update({ place: null, flip: false })}
        empty={armed === 'place' ? 'Click a plane or a flat face' : "The part's origin"}
      />
      {form.place && <Check label="Flip" checked={form.flip} onChange={(flip) => panel.update({ flip })} />}
      <MateSelect
        origins={sourceJointOrigins(services.editor.document, form.source)}
        mate={form.mate}
        picking={armed === 'mate'}
        onChange={(mate) => {
          setArmed(null);
          panel.update({ mate });
        }}
        onPick={() => setArmed('mate')}
      />
      <ExprField
        label={form.place ? 'X on the face' : 'X'}
        value={form.x}
        unit="mm"
        onChange={(x) => panel.update({ x })}
        onEnter={panel.confirm}
      />
      <ExprField
        label={form.place ? 'Y on the face' : 'Y'}
        value={form.y}
        unit="mm"
        onChange={(y) => panel.update({ y })}
        onEnter={panel.confirm}
      />
      <ExprField
        label={form.place ? 'Offset' : 'Z'}
        value={form.z}
        unit="mm"
        onChange={(z) => panel.update({ z })}
        onEnter={panel.confirm}
      />
      {!form.rotation &&
        (['X', 'Y', 'Z'] as const).map((axis, i) => (
          <ExprField
            key={axis}
            label={`Rotation ${axis}`}
            value={form.angles[i] as string}
            unit="deg"
            onChange={(text) =>
              panel.update((f) => {
                const angles = [...f.angles] as typeof f.angles;
                angles[i] = text;
                return { angles };
              })
            }
            onEnter={panel.confirm}
          />
        ))}
      <ComponentParameters
        fields={fields}
        resolved={resolved}
        onChange={({ values, rows }) => panel.update({ values, rows })}
        onEnter={panel.confirm}
      />
      <ToggleRow
        label="Handle"
        value={handle}
        options={[
          { id: 'translate', label: 'Move' },
          { id: 'rotate', label: 'Rotate' },
        ]}
        onChange={setHandle}
      />
      <ToggleRow
        label="Mirror"
        value={form.mirror}
        options={[
          { id: 'none', label: 'None' },
          { id: 'xy', label: 'XY' },
          { id: 'xz', label: 'XZ' },
          { id: 'yz', label: 'YZ' },
        ]}
        onChange={(mirror) => panel.update({ mirror })}
      />
      <ToggleRow
        label="Operation"
        value={form.operation}
        options={[
          { id: 'new', label: 'New' },
          { id: 'join', label: 'Join' },
          { id: 'cut', label: 'Cut' },
          { id: 'intersect', label: 'Intersect' },
        ]}
        bound={panel.values.boundText(['operation', 'op'], form.operation)}
        onChange={(operation) => panel.update({ operation })}
      />
      {form.operation !== 'new' && (
        <TargetBodies
          targets={form.targets}
          leftOut={panel.leftOut}
          armed={armed === 'targets'}
          onArm={() => setArmed('targets')}
          onChange={(targets) => panel.update({ targets })}
        />
      )}
      <DeriveBodies
        services={services}
        part={panel.target.part}
        feature={panel.target.feature}
        source={sourceKey(form.source)}
        items={form.items}
        onChange={({ items, names }) => panel.update({ items, names })}
      />
      <ErrorLine message={hint ?? (panel.errorField === 'source' ? null : panel.error)} />
      <Actions onCancel={close} onOk={panel.confirm} blocked={panel.blocked} />
    </PanelCard>
  );
}
