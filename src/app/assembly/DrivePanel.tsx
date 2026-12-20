/**
 * Drive Joint: a value for each degree of freedom of one joint; the solve
 * holds the one last typed there and moves the rest, the joint's other
 * degrees of freedom too, a closed loop closing around it. The preview moves the instances as the solve places them, and OK
 * writes the joint's state and the pose. A value past a limit, the joint's
 * own or one a motion link carries over, stops at it, and the panel says
 * so; one the joints cannot all hold at is refused. A joint whose turn and
 * slide a screw link ties drives by either: the other follows as it is
 * typed and shows as the linked one.
 */
import { useEffect } from 'react';
import { Gauge } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import { Actions, ErrorLine, ExprField, Note, PanelCard } from '../modeling/panelKit';
import {
  DOF_LABELS,
  dofsOf,
  assemblyOf,
  driveOutcome,
  isTranslation,
  jointLabel,
  jointLocked,
  rowsOf,
} from './assembly';
import { assemblyDisplay } from './focus';
import { drivenState, followLink, ownLink, type OwnLink } from './relations';
import { driveFrom, othersOf, shownPose } from './jointActions';
import { useAssemblyPanel, type AssemblyPanelSpec } from './usePanel';
import { useSlice } from '../hooks';
import { T } from '../theme/tokens';
import { H } from '../theme/hues';

interface DriveForm {
  joint: string;
  /** Where the joint stands as shown, the drive's start: as opened, then the last preview that closed. */
  from: Record<string, number> | undefined;
  /** Where every other joint stands then, the pose the drive goes on from. */
  pose: Record<string, Record<string, number>> | undefined;
  values: Record<string, string>;
  /** The screw link tying the joint's own turn and slide, if any. */
  link: OwnLink | null;
  /** The value the link sets from the other one typed. */
  derived: string | null;
  /**
   * The degree of freedom last typed, which the drive holds; the joint's
   * others move with the loop, as a slide follows the turn driven. None
   * typed yet holds none: the panel opens on the pose shown.
   */
  driving: string | null;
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
    const dofs = dofsOf(joint);
    const link = ownLink(services.editor.document, assembly, joint.id as string);
    const display = services.display.getState().display;
    const pose = shownPose(display, assembly);
    return {
      joint: joint.id as string,
      from: driveFrom(display, services.editor.document, assembly, joint.id as string),
      pose: pose ? othersOf(pose, joint.id as string) : undefined,
      values: Object.fromEntries(dofs.map((d) => [d, String(Math.round((solved[d] ?? 0) * 1e6) / 1e6)])),
      link,
      derived: link?.slide ?? null,
      driving: null,
    };
  },
  build(editor, assembly, form) {
    const typed = drivenState(form.values, form.link, form.derived);
    if ('wrong' in typed)
      return {
        ok: false,
        message: `${DOF_LABELS[typed.wrong] ?? typed.wrong} is a number of ${isTranslation(typed.wrong) ? 'mm' : 'degrees'}`,
      };
    const { state } = typed;
    const asm = assemblyOf(editor.document, assembly);
    // Driven from the pose shown, so the mechanism stays on its branch, and one it cannot reach leaves it there.
    const { from, pose } = form;
    const dofs = heldDofs(form);
    return {
      ok: true,
      commands: [{ type: 'editAssemblyRow', row: form.joint, set: { state } }],
      label: `Drive ${asm ? jointLabel(asm, form.joint) : 'joint'}`,
      drive: {
        assembly,
        joint: form.joint,
        ...(from ? { from } : {}),
        ...(pose ? { pose } : {}),
        ...(dofs ? { dofs } : {}),
      },
    };
  },
};

/**
 * The degrees of freedom a drive holds: the one last typed, or none before
 * any is; both the joint's own turn and slide where a screw link ties them,
 * the one typed and the one it sets (undefined: all).
 */
function heldDofs(form: DriveForm): string[] | undefined {
  const tied = !!form.link && (form.driving === form.link.turn || form.driving === form.link.slide);
  return tied ? undefined : form.driving ? [form.driving] : [];
}

/** Whether two poses give every joint the same values. */
function samePose(
  a: Readonly<Record<string, Record<string, number>>>,
  b: Readonly<Record<string, Record<string, number>>>,
): boolean {
  const ids = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...ids].every((id) => {
    const x = a[id] ?? {};
    const y = b[id] ?? {};
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].every(
      (dof) => Math.abs((x[dof] ?? NaN) - (y[dof] ?? NaN)) <= 1e-9,
    );
  });
}

export function DrivePanel(props: PanelProps) {
  const { services, close } = props;
  const panel = useAssemblyPanel(props, SPEC);
  const shown = useSlice(services.display, (s) => (s.candidate ? s.display : null));
  const shownDoc = useSlice(services.display, (s) => (s.candidate ? s.document : null));
  // A preview of the values typed that closes is where the next one starts: one out of reach then stays there.
  const form = panel?.form;
  const update = panel?.update;
  const assembly = panel?.assembly;
  useEffect(() => {
    if (!form || !update || !assembly || !shown || !shownDoc) return;
    const row = rowsOf(assemblyOf(shownDoc, assembly), 'joints').find((j) => j.id === form.joint);
    const typed = row?.state as Record<string, number> | undefined;
    const written = drivenState(form.values, form.link, form.derived);
    const asTyped = 'state' in written && Object.entries(written.state).every(([dof, v]) => v === typed?.[dof]);
    const outcome = assemblyDisplay(shown, assembly);
    if (!asTyped || outcome?.drive?.joint !== form.joint || !outcome.drive.closed) return;
    const from = outcome.joints[form.joint] ?? {};
    const pose = othersOf(shownPose(shown, assembly) ?? {}, form.joint);
    if (!samePose({ [form.joint]: from, ...pose }, { [form.joint]: form.from ?? {}, ...(form.pose ?? {}) }))
      update({ from, pose });
  }, [form, update, assembly, shown, shownDoc]);
  if (!panel) return null;
  const asm = assemblyOf(services.editor.document, panel.assembly);
  // How the drive previewed: stopped by a limit, or out of reach.
  const outcome =
    shown && shownDoc
      ? driveOutcome(shownDoc, shown, { assembly: panel.assembly, joint: panel.form.joint, dofs: heldDofs(panel.form) })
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
          onChange={(v) => panel.update((f) => ({ ...followLink(f.values, f.link, dof, v), driving: dof }))}
          onEnter={panel.confirm}
        />
      ))}
      <Note message={outcome.note} />
      <ErrorLine message={panel.error ?? outcome.refusal} />
      <Actions onCancel={close} onOk={panel.confirm} blocked={panel.blocked} />
    </PanelCard>
  );
}
