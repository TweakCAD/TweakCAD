/**
 * The Joint panel: a joint kind, then where the first and the second instance
 * join (a flat face's centre, a round face's axis, a sphere's centre, a
 * round edge's centre, a straight edge's midpoint, a vertex, or a default
 * plane of the assembly), an offset and angle between them, and limits per degree of
 * freedom. As built, it takes the two components and, for every kind but
 * rigid, one joint origin on either of them, whose frame is the joint's. The
 * joint moves Component 1 relative to Component 2: its values, offsets,
 * angle and flip are the first's. While it is open, the joint's frame is
 * drawn where the parts stand: its origin, the axes it slides along or turns
 * about, and a triad (the first pick's, before the second). Under an
 * axis end it says where the end sits along its axis: at its face's centre
 * of mass, which moves as the face grows. The
 * preview shows the two instances moved together; OK
 * writes both joint origins and the joint, with the pose it solves to. Opened
 * on an existing joint (Edit Joint), it reads the joint back and rewrites
 * what changed.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link2 } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import { useClicks, usePicking } from '../modeling/usePanel';
import { useSlice } from '../hooks';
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
  heldFast,
  instanceAt,
  instanceLabel,
  jointLabel,
  rowInstanceAt,
  type JointKind,
  type SlideAxis,
} from './assembly';
import {
  asBuiltOffset,
  asksOrigin,
  axisPlace,
  builtOffset,
  componentEnd,
  defaultSlide,
  endFrame,
  fitEnds,
  formDofs,
  joinsComponents,
  jointCommands,
  jointEnd,
  jointFrame,
  newJointForm,
  originRefusal,
  originSide,
  pickRefusal,
  readJoint,
  type JointEnd,
  type JointForm,
} from './joints';
import { useAssemblyPanel, type AssemblyPanelSpec } from './usePanel';
import { useJointGlyph } from './jointGlyph';
import type { Placement } from '@tweakcad/worker/src/v2/service/types';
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
      return {
        ok: false,
        message: built.message,
        quiet:
          !form.first || !form.second || (asksOrigin(form) && !form.origin) || (!!form.asBuilt && !builtOffset(form)),
      };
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

/** The axes of the second component's joint frame a pin-slot's slot may run along: across the pin's turn about z. */
const PIN_SLOT_SLIDE_OPTIONS = SLIDE_OPTIONS.filter((o) => o.id !== 'z');

export function JointPanel(props: PanelProps) {
  const { services, viewport, close } = props;
  const panel = useAssemblyPanel(props, SPEC);
  // An edited joint has both ends: a click replaces the first until another end is armed.
  const [armed, setArmed] = useState<'first' | 'second' | 'origin'>('first');
  const [hint, setHint] = useState<string | null>(null);
  // The form as it stands when a pick resolves, which may be after later renders.
  const latestForm = useRef(panel?.form);
  useLayoutEffect(() => {
    latestForm.current = panel?.form;
  });
  const whole = !!panel && joinsComponents(panel.form);
  const withOrigin = !!panel && asksOrigin(panel.form);
  // The joint origin is armed only while the form takes one.
  const slotArmed = armed === 'origin' && !withOrigin ? 'first' : armed;
  usePicking(services, { kinds: ['face', 'edge', 'vertex', 'standard'], standardPlanes: !whole });

  useClicks(services, viewport, (item: SelectionItem | null) => {
    if (!panel || !item) return;
    const doc = services.editor.document;
    const display = services.display.getState().display;
    const asm = assemblyOf(doc, panel.assembly);
    const index = 'key' in item ? item.instance?.index : undefined;
    const id = index === undefined ? null : instanceAt(display, panel.assembly, index);
    const label = asm && id ? instanceLabel(doc, asm, id) : 'instance';
    const slot = slotArmed;
    const picked =
      whole && slot !== 'origin' ? Promise.resolve(componentEnd(doc, display, item)) : jointEnd(services, item, label);
    void picked.then((end) => {
      if ('problem' in end) {
        setHint(end.problem);
        return;
      }
      const form = latestForm.current;
      if (!form) return;
      const now = services.display.getState().display;
      if (slot === 'origin') {
        // The joint origin lies on one of the two components.
        const refused = originRefusal(services.editor.document, now, panel.assembly, form, end, label);
        setHint(refused);
        if (!refused) panel.update({ origin: end });
        return;
      }
      // A joint joins two instances: a pick on the instance the other end lies on is refused, as the other end names it.
      const refused = pickRefusal(form, slot, end, label);
      if (refused) {
        setHint(refused);
        return;
      }
      setHint(null);
      const patch: Partial<JointForm> = slot === 'first' ? { first: end } : { second: end };
      // A joint origin left on neither component is picked again.
      if (form.origin && !originSide(services.editor.document, now, panel.assembly, { ...form, ...patch }))
        patch.origin = null;
      panel.update(patch);
      const after = { ...form, ...patch };
      if (slot === 'first' && !after.second) setArmed('second');
      else if (asksOrigin(after) && !after.origin) setArmed('origin');
      else if (slot === 'first') setArmed('second');
    });
  });

  // Where each axis end sits along its axis, which nothing else shows: it moves as its face grows.
  const [places, setPlaces] = useState<{ first: string | null; second: string | null; origin: string | null }>({
    first: null,
    second: null,
    origin: null,
  });
  const [endFirst, endSecond, endOrigin] = [
    panel?.form.first ?? null,
    panel?.form.second ?? null,
    panel?.form.origin ?? null,
  ];
  useEffect(() => {
    if (!panel) return;
    let live = true;
    const of = (end: JointEnd | null) => (end ? axisPlace(services, panel.assembly, end) : Promise.resolve(null));
    void Promise.all([of(endFirst), of(endSecond), of(endOrigin)]).then(([first, second, origin]) => {
      if (live) setPlaces({ first, second, origin });
    });
    return () => {
      live = false;
    };
    // Worked out again only when an end changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endFirst, endSecond, endOrigin]);

  // As built: once the components and the joint origin are picked, the placed end is worked out from where the parts
  // stand; on an edited joint, again when its kind or slide axis changes, which keeps its values or starts them at 0.
  const pending =
    panel?.form.asBuilt &&
    panel.form.first &&
    panel.form.second &&
    (!asksOrigin(panel.form) || panel.form.origin) &&
    !builtOffset(panel.form)
      ? panel.form
      : null;
  useEffect(() => {
    if (!panel || !pending?.first || !pending.second) return;
    const { first, second, origin } = pending;
    let live = true;
    const edited = pending.editing
      ? { joint: pending.editing.joint, kind: pending.kind, slide: pending.slide }
      : undefined;
    void asBuiltOffset(services, panel.assembly, { first, second, origin: origin ?? null }, edited).then((r) => {
      if (!live) return;
      if (r.ok) panel.update({ built: r.built });
      else setHint(r.message);
    });
    return () => {
      live = false;
    };
    // Worked out again only when the picks, the kind or the slide axis change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending?.first, pending?.second, pending?.origin, pending?.kind, pending?.slide]);

  // The joint's frame, where the parts stand: where it will turn or slide. Before the second pick, the first's.
  // Worked out again only when what it is made from changes.
  const glyphKey = panel
    ? JSON.stringify({
        kind: panel.form.kind,
        slide: panel.form.slide,
        asBuilt: !!panel.form.asBuilt,
        ends: [panel.form.first, panel.form.second, panel.form.origin ?? null],
        built: builtOffset(panel.form) ?? null,
        offsets: [panel.form.offsetX, panel.form.offsetY, panel.form.offset, panel.form.angle],
      })
    : null;
  const [glyph, setGlyph] = useState<{ key: string; at: Placement | null; dofs: readonly string[] } | null>(null);
  useEffect(() => {
    if (!panel || !glyphKey) return;
    const { form } = panel;
    const joint = jointFrame(services.editor, panel.assembly, form);
    const frame = joint ?? (!form.asBuilt && form.first ? endFrame(services.editor, form.first) : null);
    if (!frame) return;
    const dofs = joint ? formDofs(form) : [];
    let live = true;
    void services.client.assemblyFrames?.(panel.assembly, [frame]).then((at) => {
      if (live) setGlyph({ key: glyphKey, at: at[0] ?? null, dofs });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glyphKey]);
  const shownGlyph = glyphKey && glyph?.key === glyphKey ? glyph : null;
  useJointGlyph(viewport, shownGlyph?.at ?? null, shownGlyph?.dofs ?? []);

  // An edited joint's ends whose joint origins did not build are marked, with why: its rows keep their ids.
  const pauses = useSlice(services.display, (s) => s.display?.pauses);
  if (!panel) return null;
  const { form } = panel;
  // The joint origin row of each slot: as built with a joint origin, the origin's end is on its component's row.
  const rowOfSlot = (slot: 'first' | 'second' | 'origin') => {
    const on = form.built?.on;
    if (!form.editing) return null;
    if (slot === 'origin') return on ? form.editing[on] : null;
    return form.origin && on === slot ? null : form.editing[slot];
  };
  const paused = (slot: 'first' | 'second' | 'origin') => {
    const row = rowOfSlot(slot);
    return row ? (pauses?.find((p) => p.feature === row)?.message ?? null) : null;
  };
  const shown = (slot: 'first' | 'second' | 'origin') => {
    const end = form[slot];
    return end ? [paused(slot) ? { ...end, missing: true } : end] : [];
  };
  // A change of kind or of As built may turn picks into components or back.
  const refit = (patch: Partial<JointForm>) =>
    panel.update(fitEnds(services.editor.document, services.display.getState().display, panel.assembly, form, patch));
  const dofs = formDofs(form);
  // A pin-slot's slot is the second component's: it runs along that one's x or y axis (Slide), which Angle turns.
  const pinSlot = form.kind === 'pinSlot';
  const asm = assemblyOf(services.editor.document, panel.assembly);
  // Two picks held fast (both grounded, or held to the ground or to each other) make a joint that cannot move.
  const rowOf = (end: JointEnd) =>
    end.index === null ? null : rowInstanceAt(services.display.getState().display, panel.assembly, end.index);
  const fast =
    form.first && form.second && dofs.length > 0
      ? heldFast(services.editor.document, panel.assembly, [rowOf(form.first), rowOf(form.second)], form.editing?.joint)
      : null;
  const next = form.editing
    ? asm
      ? `Edit ${jointLabel(asm, form.editing.joint)}`
      : 'Edit Joint'
    : asm
      ? jointLabel({ ...asm, joints: [...(asm.joints as unknown[]), { id: '', kind: form.kind }] }, '')
      : 'Joint';
  return (
    <PanelCard title={next} icon={<Link2 size={14} color={H.indigo} />} onClose={close}>
      <Select
        label="Type"
        value={form.kind}
        options={KIND_OPTIONS}
        onChange={(kind) => refit({ kind, limits: {}, slide: defaultSlide(kind) })}
      />
      {(form.kind === 'slider' || pinSlot) && (
        <Select
          label="Slide"
          value={form.slide}
          options={pinSlot ? PIN_SLOT_SLIDE_OPTIONS : SLIDE_OPTIONS}
          onChange={(slide) => panel.update({ slide, limits: {} })}
        />
      )}
      <PickList
        label={pinSlot ? 'Component 1 (pin)' : 'Component 1'}
        single
        items={shown('first')}
        armed={slotArmed === 'first'}
        onArm={() => setArmed('first')}
        onRemove={() => panel.update({ first: null })}
        empty={whole ? 'Click a component' : pinSlot ? 'Click the pin' : 'Click a face, an edge or a vertex'}
      />
      <Detail text={form.first ? places.first : null} />
      <Note message={form.first ? paused('first') : null} />
      <PickList
        label={pinSlot ? 'Component 2 (slot)' : 'Component 2'}
        single
        items={shown('second')}
        armed={slotArmed === 'second'}
        onArm={() => setArmed('second')}
        onRemove={() => panel.update({ second: null })}
        empty={
          whole ? 'Click a component' : pinSlot ? 'Click the slot the pin slides in' : 'Click where the first joins it'
        }
      />
      <Detail text={form.second ? places.second : null} />
      <Note message={form.second ? paused('second') : null} />
      {withOrigin && (
        <>
          <PickList
            label="Joint origin"
            single
            items={shown('origin')}
            armed={slotArmed === 'origin'}
            onArm={() => setArmed('origin')}
            onRemove={() => panel.update({ origin: null })}
            empty="Click a face, an edge or a vertex of either component"
          />
          <Detail text={form.origin ? places.origin : null} />
          <Note message={form.origin ? paused('origin') : null} />
        </>
      )}
      {/* What a click could not take is said beside the picks, where the eye is. */}
      <Note message={hint} />
      <Note message={fast ? `${fast}: the joint cannot move` : null} />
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
      <Actions onCancel={close} onOk={panel.confirm} blocked={panel.blocked} />
    </PanelCard>
  );
}
