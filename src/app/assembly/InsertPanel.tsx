/**
 * Insert: an instance of a part or an assembly of this document, or of a
 * component already in its library, placed in the shown assembly at a
 * position and a rotation about the scene's X, Y and Z axes, optionally
 * grounded; a component with
 * configurations is inserted in the one chosen (its own by default). A
 * component from the catalogue comes in through the Components panel.
 *
 * On OK the Drag panel opens on the new instance, its gizmo on it, so it
 * can be placed at once.
 */
import { PackagePlus } from 'lucide-react';
import type { Json } from '@tweakcad/editor';
import type { PanelProps } from '../AppShell';
import { partsOf } from '../features';
import { Actions, Check, ErrorLine, PanelCard, Select } from '../modeling/panelKit';
import { assembliesOf, definitionName, instanceRow, libraryOf, libraryValue } from './assembly';
import { startAssemblyPanel } from './commands';
import { ORIGIN, type PlacementEdit } from './componentEdit';
import { parseTriple, placementOf } from './placement';
import { PlacementSection } from './PlacementFields';
import { componentConfigurations, rowOverrides, type ComponentConfiguration } from './library';
import { useAssemblyPanel, type AssemblyPanelSpec } from './usePanel';
import { T } from '../theme/tokens';
import { H } from '../theme/hues';

/** The select entry that keeps a component's own configuration row. */
const OWN_ROW = '\u0000own';

export interface InsertForm {
  source: string;
  /** Where it is placed: a translation (mm) and a rotation (deg) about X, then the turned Y, then the turned Z. */
  placement: PlacementEdit;
  grounded: boolean;
  /** The configuration row chosen by input id; null or absent keeps the component's own. */
  rows: Record<string, string | null>;
}

/** The configurations of a library component, by its `component:<entry>` source; none for a part or an assembly. */
export function sourceConfigurations(doc: Json, source: string): ComponentConfiguration[] {
  const [kind, id] = source.split(':');
  if (kind !== 'component') return [];
  const entry = libraryOf(doc).find((e) => e.id === id);
  const definition = ((entry?.content as Json | undefined)?.inline as Json | undefined)?.definition as Json | undefined;
  return definition ? componentConfigurations(definition) : [];
}

function sources(doc: Json, assembly: string): { id: string; label: string }[] {
  return [
    ...partsOf(doc).map((p) => ({ id: `part:${String(p.id)}`, label: String(p.name) })),
    ...assembliesOf(doc)
      .filter((a) => a.id !== assembly)
      .map((a) => ({ id: `assembly:${String(a.id)}`, label: `${String(a.name)} (assembly)` })),
    ...libraryOf(doc)
      .filter((e) => e.kind === 'document')
      .map((e) => ({ id: `component:${String(e.id)}`, label: `${String(e.name)} (component)` })),
  ];
}

export const INSERT_SPEC: AssemblyPanelSpec<InsertForm> = {
  title: 'Insert',
  create(services, assembly) {
    const first = sources(services.editor.document, assembly)[0];
    return { source: first?.id ?? '', placement: ORIGIN, grounded: false, rows: {} };
  },
  build(editor, assembly, form) {
    const [kind, id] = form.source.split(':');
    if (!kind || !id) return { ok: false, message: 'Choose what to insert' };
    const of: Json =
      kind === 'part'
        ? { part: { id } }
        : kind === 'assembly'
          ? { assembly: { id } }
          : { component: { value: libraryValue(editor, id) } };
    const position = parseTriple(form.placement.position);
    const angles = parseTriple(form.placement.rotation);
    if (!position) return { ok: false, message: 'The position is in numbers of mm' };
    if (!angles) return { ok: false, message: 'The rotation is three angles in degrees' };
    const overrides = rowOverrides(sourceConfigurations(editor.document, form.source), form.rows);
    const row = instanceRow(editor, of, {
      placement: placementOf(position, angles),
      grounded: form.grounded,
      overrides,
    });
    return {
      ok: true,
      commands: [{ type: 'addAssemblyRow', assembly, table: 'instances', row }],
      label: `Insert ${definitionName(editor.document, of)}`,
    };
  },
  after(services, built) {
    const command = built.commands[0];
    const id = command && command.type === 'addAssemblyRow' ? String(command.row.id) : null;
    if (!id) return;
    startAssemblyPanel(services, 'assembly.move', 'Drag', id);
  },
};

export function InsertPanel(props: PanelProps) {
  const { services, close } = props;
  const panel = useAssemblyPanel(props, INSERT_SPEC);
  if (!panel) return null;
  const { form } = panel;
  const options = sources(services.editor.document, panel.assembly);
  const configurations = sourceConfigurations(services.editor.document, form.source);
  return (
    <PanelCard title="Insert" icon={<PackagePlus size={14} color={H.indigo} />} onClose={close}>
      {options.length === 0 ? (
        <div style={{ fontSize: 12, color: T.textTertiary }}>There is nothing to insert yet.</div>
      ) : (
        <Select
          label="Insert"
          value={form.source}
          options={options}
          onChange={(source) => panel.update({ source, rows: {} })}
        />
      )}
      {configurations.map((c) => (
        <Select
          key={c.input.id}
          label={configurations.length > 1 ? c.input.name : 'Configuration'}
          value={form.rows[c.input.id] ?? OWN_ROW}
          options={[
            { id: OWN_ROW, label: c.own ? `Component's own (${c.own})` : "Component's own" },
            ...c.options.map((o) => ({ id: o, label: o })),
          ]}
          onChange={(row) => panel.update((f) => ({ rows: { ...f.rows, [c.input.id]: row === OWN_ROW ? null : row } }))}
        />
      ))}
      <PlacementSection
        placement={form.placement}
        onChange={(placement) => panel.update({ placement })}
        onEnter={panel.confirm}
      />
      <Check label="Ground it" checked={form.grounded} onChange={(grounded) => panel.update({ grounded })} />
      <ErrorLine message={panel.error} />
      <Actions onCancel={close} onOk={panel.confirm} blocked={panel.blocked} />
    </PanelCard>
  );
}
