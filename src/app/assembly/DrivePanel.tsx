/**
 * Drive Joint: a value for each degree of freedom of one joint; the solve
 * holds the joint there and moves the rest, a closed loop closing around
 * it. The preview moves the instances as the solve places them, and OK
 * writes the joint's state and the pose. A value past a limit, the joint's
 * own or one a motion link carries over, stops at it, and the panel says
 * so; one the joints cannot all hold at is refused. A joint whose turn and
 * slide a screw link ties drives by either: the other follows as it is
 * typed and shows as the linked one.
 */
import { Gauge } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import { Actions, ErrorLine, ExprField, Note, PanelCard } from '../modeling/panelKit';
import {
  DOF_LABELS,
  JOINT_KINDS,
  assemblyOf,
  driveOutcome,
  isTranslation,
  jointLabel,
  jointLocked,
  rowsOf,
  type JointKind,
} from './assembly';
import { assemblyDisplay } from './focus';
import { numberOf } from './joints';
import { followLink, ownLink, type OwnLink } from './relations';
import { driveFrom } from './jointActions';
import { useAssemblyPanel, type AssemblyPanelSpec } from './usePanel';
import { useSlice } from '../hooks';
import { T } from '../theme/tokens';
import { H } from '../theme/hues';

interface DriveForm {
  joint: string;
  /** Where the joint stands as shown, the drive's start. */
  from: Record<string, number> | undefined;
  values: Record<string, string>;
  /** The screw link tying the joint's own turn and slide, if any. */
  link: OwnLink | null;
  /** The value the link sets from the other one typed. */
  derived: string | null;
}

const SPEC: AssemblyPanelSpec<DriveForm> = {
  title: 'Drive Joint',
  refusal: 'Unlock the joint to drive it',
  create(services, assembly, request) {
    const asm = assemblyOf(services.editor.document, assembly);
    const joint = rowsOf(asm, 'joints').find((j) => j.id === request.from);
    // A locked joint holds where it stands; it is unlocked first.
    if (!joint || jointLocked(services.editor.document, asm, joint.id as string)) return null;
    const solved = assemblyDisplay(services.display.getState().display, assembly)?.joints[joint.id as string] ?? {};
    const dofs = JOINT_KINDS[joint.kind as JointKind]?.dofs ?? [];
    const link = ownLink(services.editor.document, assembly, joint.id as string);
    return {
      joint: joint.id as string,
      from: driveFrom(services.display.getState().display, services.editor.document, assembly, joint.id as string),
      values: Object.fromEntries(dofs.map((d) => [d, String(Math.round((solved[d] ?? 0) * 1e6) / 1e6)])),
      link,
      derived: link?.slide ?? null,
    };
  },
  build(editor, assembly, form) {
    const state: Record<string, number> = {};
    for (const [dof, text] of Object.entries(form.values)) {
      const n = numberOf(text);
      if (n === null)
        return {
          ok: false,
          message: `${DOF_LABELS[dof] ?? dof} is a number of ${isTranslation(dof) ? 'mm' : 'degrees'}`,
        };
      state[dof] = n;
    }
    const asm = assemblyOf(editor.document, assembly);
    // Driven from where it stands as shown, so the mechanism stays on its branch.
    const from = form.from;
    return {
      ok: true,
      commands: [{ type: 'editAssemblyRow', row: form.joint, set: { state } }],
      label: `Drive ${asm ? jointLabel(asm, form.joint) : 'joint'}`,
      drive: { assembly, joint: form.joint, ...(from ? { from } : {}) },
    };
  },
};

export function DrivePanel(props: PanelProps) {
  const { services, close } = props;
  const panel = useAssemblyPanel(props, SPEC);
  const shown = useSlice(services.display, (s) => (s.candidate ? s.display : null));
  const shownDoc = useSlice(services.display, (s) => (s.candidate ? s.document : null));
  if (!panel) return null;
  const asm = assemblyOf(services.editor.document, panel.assembly);
  // How the drive previewed: stopped by a limit, or out of reach.
  const outcome =
    shown && shownDoc
      ? driveOutcome(shownDoc, shown, { assembly: panel.assembly, joint: panel.form.joint })
      : { refusal: null, note: null };
  return (
    <PanelCard
      title={`Drive ${asm ? jointLabel(asm, panel.form.joint) : 'Joint'}`}
      icon={<Gauge size={14} color={H.indigo} />}
      onClose={close}
    >
      {Object.keys(panel.form.values).length === 0 && (
        <div style={{ fontSize: 12, color: T.textTertiary, padding: '4px 0' }}>A rigid joint does not move.</div>
      )}
      {Object.entries(panel.form.values).map(([dof, text], i) => (
        <ExprField
          key={dof}
          label={`${DOF_LABELS[dof] ?? dof}${dof === panel.form.derived ? ' (linked)' : ''}`}
          value={text}
          unit={isTranslation(dof) ? 'mm' : '°'}
          autoFocus={i === 0}
          onChange={(v) => panel.update((f) => followLink(f.values, f.link, dof, v))}
          onEnter={panel.confirm}
        />
      ))}
      <Note message={outcome.note} />
      <ErrorLine message={panel.error ?? outcome.refusal} />
      <Actions onCancel={close} onOk={panel.confirm} />
    </PanelCard>
  );
}
