/**
 * The Joint panel: a joint kind, then where the first and the second instance
 * join (a flat face's centre, a round face's axis, a sphere's centre, a
 * round edge's centre, a straight edge's midpoint, a vertex, or a default
 * plane of the assembly), an offset and angle between them, and limits per degree of
 * freedom; a rigid joint as built takes the two components only. Under an
 * axis end it says where the end sits along its axis: at its face's centre
 * of mass, which moves as the face grows. The
 * preview shows the second instance moved onto the first; OK
 * writes both joint origins and the joint, with the pose it solves to. Opened
 * on an existing joint (Edit Joint), it reads the joint back and rewrites
 * what changed.
 */
import { useEffect, useState } from 'react';
import { Link2 } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import { useClicks, usePicking } from '../modeling/usePanel';
import {
  Actions,
  Check,
  Detail,
  ErrorLine,
  ExprField,
  Note,
  PanelCard,
  PickList,
  Row,
  Select,
  styles,
} from '../modeling/panelKit';
import type { SelectionItem } from '../selection';
import {
  JOINT_KINDS,
  DOF_LABELS,
  assemblyOf,
  instanceAt,
  instanceLabel,
  jointLabel,
  type JointKind,
  type SlideAxis,
} from './assembly';
import {
  asBuiltOffset,
  axisPlace,
  builtOffset,
  componentEnd,
  fitEnds,
  formDofs,
  joinsComponents,
  jointCommands,
  jointEnd,
  newJointForm,
  readJoint,
  type JointEnd,
  type JointForm,
} from './joints';
import { useAssemblyPanel, type AssemblyPanelSpec } from './usePanel';
import { H } from '../theme/hues';

const SPEC: AssemblyPanelSpec<JointForm> = {
  title: 'Joint',
  create: (services, assembly, request) => {
    if (!request.from) return newJointForm();
    const doc = services.editor.document;
    const display = services.display.getState().display;
    const read = readJoint(doc, display, assembly, request.from);
    // A rigid joint made as built on picks is read as its two components, and OK writes it so.
    return read && { ...read, ...fitEnds(doc, display, assembly, read, {}) };
  },
  refusal: 'This joint was not made in the Joint panel; it can be driven, suppressed or deleted',
  build(editor, assembly, form) {
    const built = jointCommands(editor, assembly, form);
    if (!built.ok)
      return { ok: false, message: built.message, quiet: !form.a || !form.b || (!!form.asBuilt && !builtOffset(form)) };
    const asm = assemblyOf(editor.document, assembly);
    const label = form.editing
      ? `Edit ${asm ? jointLabel(asm, form.editing.joint) : 'joint'}`
      : `Add ${JOINT_KINDS[form.kind].label} joint`;
    return { ok: true, commands: built.commands, label };
  },
};

const KIND_OPTIONS = (Object.keys(JOINT_KINDS) as JointKind[]).map((id) => ({ id, label: JOINT_KINDS[id].label }));

/** The axes of the joint frame a slider may slide along. */
const SLIDE_OPTIONS: { id: SlideAxis; label: string }[] = [
  { id: 'x', label: 'X axis' },
  { id: 'y', label: 'Y axis' },
  { id: 'z', label: 'Z axis' },
];

export function JointPanel(props: PanelProps) {
  const { services, viewport, close } = props;
  const panel = useAssemblyPanel(props, SPEC);
  // An edited joint has both ends: a click replaces the first until another end is armed.
  const [armed, setArmed] = useState<'a' | 'b'>('a');
  const [hint, setHint] = useState<string | null>(null);
  const whole = !!panel && joinsComponents(panel.form);
  usePicking(services, { kinds: ['face', 'edge', 'vertex', 'standard'], standardPlanes: !whole });

  useClicks(services, viewport, (item: SelectionItem | null) => {
    if (!panel || !item) return;
    const doc = services.editor.document;
    const display = services.display.getState().display;
    const asm = assemblyOf(doc, panel.assembly);
    const index = 'key' in item ? item.instance?.index : undefined;
    const id = index === undefined ? null : instanceAt(display, panel.assembly, index);
    const label = asm && id ? instanceLabel(doc, asm, id) : 'instance';
    const slot = armed;
    const picked = whole ? Promise.resolve(componentEnd(doc, display, item)) : jointEnd(services, item, label);
    void picked.then((end) => {
      if ('problem' in end) {
        setHint(end.problem);
        return;
      }
      setHint(null);
      panel.update(slot === 'a' ? { a: end } : { b: end });
      if (slot === 'a') setArmed('b');
    });
  });

  // Where each axis end sits along its axis, which nothing else shows: it moves as its face grows.
  const [places, setPlaces] = useState<{ a: string | null; b: string | null }>({ a: null, b: null });
  const [endA, endB] = [panel?.form.a ?? null, panel?.form.b ?? null];
  useEffect(() => {
    if (!panel) return;
    let live = true;
    const of = (end: JointEnd | null) => (end ? axisPlace(services, panel.assembly, end) : Promise.resolve(null));
    void Promise.all([of(endA), of(endB)]).then(([a, b]) => {
      if (live) setPlaces({ a, b });
    });
    return () => {
      live = false;
    };
    // Worked out again only when an end changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endA, endB]);

  // As built: once both ends are picked, the second end's offset is worked out from where the parts stand.
  const pending = panel?.form.asBuilt && panel.form.a && panel.form.b && !builtOffset(panel.form) ? panel.form : null;
  useEffect(() => {
    if (!panel || !pending?.a || !pending.b) return;
    const { a, b } = pending;
    let live = true;
    // An edited joint keeps its values: the offset keeps the parts where they stand at them.
    const edited = pending.editing ? { joint: pending.editing.joint, kind: pending.kind } : undefined;
    void asBuiltOffset(services, panel.assembly, a, b, edited).then((r) => {
      if (!live) return;
      if (r.ok) panel.update({ built: { a, b, offset: r.offset } });
      else setHint(r.message);
    });
    return () => {
      live = false;
    };
    // Worked out again only when the picks or the option change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.a, pending?.b]);

  if (!panel) return null;
  const { form } = panel;
  // A change of kind or of As built may turn picks into components or back.
  const refit = (patch: Partial<JointForm>) =>
    panel.update(fitEnds(services.editor.document, services.display.getState().display, panel.assembly, form, patch));
  const dofs = formDofs(form);
  const asm = assemblyOf(services.editor.document, panel.assembly);
  const next = form.editing
    ? asm
      ? `Edit ${jointLabel(asm, form.editing.joint)}`
      : 'Edit Joint'
    : asm
      ? jointLabel({ ...asm, joints: [...(asm.joints as unknown[]), { id: '', kind: form.kind }] }, '')
      : 'Joint';
  return (
    <PanelCard title={next} icon={<Link2 size={14} color={H.indigo} />} onClose={close}>
      <Select label="Type" value={form.kind} options={KIND_OPTIONS} onChange={(kind) => refit({ kind, limits: {} })} />
      {form.kind === 'slider' && (
        <Select
          label="Slide"
          value={form.slide}
          options={SLIDE_OPTIONS}
          onChange={(slide) => panel.update({ slide, limits: {} })}
        />
      )}
      <PickList
        label="Component 1"
        single
        items={form.a ? [form.a] : []}
        armed={armed === 'a'}
        onArm={() => setArmed('a')}
        onRemove={() => panel.update({ a: null })}
        empty={whole ? 'Click a component' : 'Click a face, an edge or a vertex'}
      />
      <Detail text={form.a ? places.a : null} />
      <PickList
        label="Component 2"
        single
        items={form.b ? [form.b] : []}
        armed={armed === 'b'}
        onArm={() => setArmed('b')}
        onRemove={() => panel.update({ b: null })}
        empty={whole ? 'Click a component' : 'Click where it joins the first'}
      />
      <Detail text={form.b ? places.b : null} />
      {/* What a click could not take is said beside the picks, where the eye is. */}
      <Note message={hint} />
      <Check label="As built" checked={!!form.asBuilt} onChange={(asBuilt) => refit({ asBuilt })} />
      {!form.asBuilt && (
        <>
          <Check
            label="Face to face"
            checked={form.flip}
            bound={form.editing && form.flip === form.editing.read.flip ? (form.editing.read.flipBound ?? null) : null}
            onChange={(flip) => panel.update({ flip })}
          />
          <ExprField
            label="Offset X"
            value={form.offsetX}
            unit="mm"
            onChange={(offsetX) => panel.update({ offsetX })}
            onEnter={panel.confirm}
          />
          <ExprField
            label="Offset Y"
            value={form.offsetY}
            unit="mm"
            onChange={(offsetY) => panel.update({ offsetY })}
            onEnter={panel.confirm}
          />
          <ExprField
            label="Offset Z"
            value={form.offset}
            unit="mm"
            onChange={(offset) => panel.update({ offset })}
            onEnter={panel.confirm}
          />
          <ExprField
            label="Angle"
            value={form.angle}
            unit="°"
            onChange={(angle) => panel.update({ angle })}
            onEnter={panel.confirm}
          />
        </>
      )}
      {dofs.length > 0 && (
        <div style={styles.section}>
          <div style={styles.sectionLabel}>Limits</div>
          {dofs.map((dof) => {
            const l = form.limits[dof] ?? { min: '', max: '' };
            const set = (patch: Partial<typeof l>) =>
              panel.update({ limits: { ...form.limits, [dof]: { ...l, ...patch } } });
            const unit = dof.startsWith('t') ? 'mm' : '°';
            return (
              <Row key={dof} label={DOF_LABELS[dof] ?? dof}>
                <div style={styles.inputGroup}>
                  <input
                    aria-label={`${dof} lowest`}
                    placeholder="free"
                    value={l.min}
                    onChange={(e) => set({ min: e.target.value })}
                    style={{ ...styles.input, width: 52 }}
                  />
                  <input
                    aria-label={`${dof} highest`}
                    placeholder="free"
                    value={l.max}
                    onChange={(e) => set({ max: e.target.value })}
                    style={{ ...styles.input, width: 52 }}
                  />
                  <span style={styles.unit}>{unit}</span>
                </div>
              </Row>
            );
          })}
        </div>
      )}
      <ErrorLine message={panel.error} />
      <Actions onCancel={close} onOk={panel.confirm} />
    </PanelCard>
  );
}
