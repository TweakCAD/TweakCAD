/**
 * Derive: another part's, an assembly's or a library component's bodies
 * brought into the active part (11.1), offset, optionally reflected in a
 * default plane for an opposite-hand part, as a new body, joined, cut or
 * intersected; every body of the source, or those of the names chosen.
 */
import { useState } from 'react';
import { Copy } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import { Actions, ErrorLine, ExprField, PanelCard, Select, ToggleRow } from '../modeling/panelKit';
import { useClicks, useFeaturePanel, usePicking, useShownPicks, useTreeClicks, type PanelSpec } from '../modeling/usePanel';
import { TARGET_PICKING, TargetBodies, toggleTarget } from '../modeling/TargetBodies';
import type { SelectionItem } from '../selection';
import { usePlacementGizmo, type GizmoMode } from '../modeling/usePlacementGizmo';
import { anglesOf, parseTriple, placementOf, tidy } from './placement';

/** A gizmo's drag written to a field: to 0.01 mm or 0.01°. */
const dragged = (n: number): string => tidy(Math.round(n * 100) / 100);
import {
  buildDerive,
  deriveConfigurations,
  deriveSources,
  newDeriveForm,
  readDerive,
  sourceKey,
  sourceOfKey,
  type DeriveForm,
} from './derive';
import { DeriveBodies } from './DeriveBodies';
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
  const [armed, setArmed] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const targeting = armed && panel !== null && panel.form.operation !== 'new';
  usePicking(services, targeting ? TARGET_PICKING : { kinds: [], standardPlanes: false });
  useShownPicks(
    services,
    panel?.target.part ?? null,
    panel && panel.form.operation !== 'new' ? panel.form.targets.map((t) => t.reference) : [],
  );
  const onClick = (item: SelectionItem | null) => {
    if (!panel || !targeting || !item) return;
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
  const dragging = usePlacementGizmo(viewport, position && angles ? placementOf(position, angles) : null, handle, (p) => {
    const turned = anglesOf(p.rotation).map(dragged) as [string, string, string];
    panel?.update({ x: dragged(p.position[0]), y: dragged(p.position[1]), z: dragged(p.position[2]), angles: turned });
  });
  useClicks(services, viewport, onClick, dragging);
  useTreeClicks(services, onClick);
  if (!panel) return null;
  const { form } = panel;
  const configurations = deriveConfigurations(services.editor.document, form.source);
  const sources = deriveSources(services.editor.document, panel.target.part).map((s) => ({
    id: s.key,
    label: s.label,
  }));
  return (
    <PanelCard title="Derive" icon={<Copy size={14} color={H.indigo} />} onClose={close}>
      {sources.length === 0 ? (
        <div style={{ fontSize: 12, color: T.textTertiary }}>There is no other part to derive from yet.</div>
      ) : (
        <Select
          label="From"
          value={sourceKey(form.source)}
          options={sources}
          onChange={(key) => panel.update({ source: sourceOfKey(key), items: { all: {} }, names: {}, rows: {} })}
        />
      )}
      <ExprField label="X" value={form.x} unit="mm" onChange={(x) => panel.update({ x })} onEnter={panel.confirm} />
      <ExprField label="Y" value={form.y} unit="mm" onChange={(y) => panel.update({ y })} onEnter={panel.confirm} />
      <ExprField label="Z" value={form.z} unit="mm" onChange={(z) => panel.update({ z })} onEnter={panel.confirm} />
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
      {configurations.map((c) => (
        <Select
          key={c.input.id}
          label={c.input.name === 'size' ? 'Size' : c.input.name}
          value={form.rows[c.input.id] ?? ''}
          options={[
            { id: '', label: `Component's own${c.own ? ` (${c.own})` : ''}` },
            ...c.options.map((o) => ({ id: o, label: o })),
          ]}
          onChange={(row) => panel.update((f) => ({ rows: { ...f.rows, [c.input.id]: row === '' ? null : row } }))}
        />
      ))}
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
          armed={armed}
          onArm={() => setArmed(true)}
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
      <ErrorLine message={hint ?? panel.error} />
      <Actions onCancel={close} onOk={panel.confirm} />
    </PanelCard>
  );
}
