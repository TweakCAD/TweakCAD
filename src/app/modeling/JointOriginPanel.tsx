/**
 * Joint Origin: a named frame of a part (7.1) that a derive of the part
 * mates (11.1), such as a motor's "Mount" on its flange. Placed on a plane
 * or flat face of the part (attached, so it follows the face) at an offset
 * in its frame, or in the part's own frame; turned, flipped, or dragged by
 * its gizmo. The viewport previews it; OK writes it as one undo step.
 *
 * Opened on `request.row` to edit a joint origin, or new in the active part.
 */
import { useEffect, useMemo, useState } from 'react';
import { Crosshair } from 'lucide-react';
import type { PanelProps } from '../AppShell';
import { candidateOf } from '../assembly/commit';
import { offsetOf, worldOf } from '../assembly/facePlacement';
import { anglesOf, parseTriple, placementOf, quaternionFromAngles, tidy } from '../assembly/placement';
import type { SelectionItem } from '../selection';
import type { ViewportPointer } from '../viewport/Viewport';
import { activePart } from './commands';
import {
  jointOriginCommand,
  jointOriginProblem,
  jointOriginsOf,
  newJointOriginForm,
  partOfJointOrigin,
  readJointOrigin,
  type JointOriginForm,
} from './jointOrigin';
import { Actions, Check, ErrorLine, ExprField, PanelCard, PickList, ToggleRow } from './panelKit';
import { kindOf, pickFor, planeFrameOf } from './picks';
import { usePlaneFrame } from './PrimitivePanel';
import { useClicks, usePicking, useShownPicks, useTreeClicks } from './usePanel';
import { usePlacementGizmo, type GizmoMode } from './usePlacementGizmo';
import { H } from '../theme/hues';

/** A gizmo's drag written to a field: to 0.01 mm or 0.01°. */
const dragged = (n: number): string => tidy(Math.round(n * 100) / 100);

const PREVIEW_DELAY = 150;

export function JointOriginPanel({ services, request, viewport, close }: PanelProps) {
  const { editor, scheduler } = services;
  const setup = useMemo(() => {
    const doc = editor.document;
    if (request.row) {
      const part = partOfJointOrigin(doc, request.row);
      const form = part ? readJointOrigin(doc, part, request.row) : null;
      return part && form ? { part, id: request.row, form } : null;
    }
    const part = activePart(services);
    if (!part) return null;
    return { part, id: editor.newId('jor'), form: newJointOriginForm(`Origin ${jointOriginsOf(doc, part).length + 1}`) };
    // The panel is keyed by its request: what it edits is settled when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!setup) close();
  }, [setup, close]);

  const [form, setForm] = useState<JointOriginForm | null>(setup?.form ?? null);
  const [armed, setArmed] = useState(!request.row);
  const [hint, setHint] = useState<string | null>(null);
  const [handle, setHandle] = useState<GizmoMode>('translate');
  const update = (patch: Partial<JointOriginForm>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const commands = () =>
    setup && form ? [jointOriginCommand(editor.document, setup.part, setup.id, form, (k) => editor.newId(k))] : [];

  // The preview follows the form a moment after it changes.
  useEffect(() => {
    if (!setup || !form) return;
    const timer = setTimeout(() => {
      if (jointOriginProblem(form)) return;
      const candidate = candidateOf(editor.document, commands());
      setHint(candidate.ok ? null : candidate.message);
      scheduler.setPreview(candidate.ok ? candidate.doc : null);
    }, PREVIEW_DELAY);
    return () => clearTimeout(timer);
    // `commands` reads the form, the key here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, setup, editor, scheduler]);
  useEffect(() => () => scheduler.setPreview(null), [scheduler]);

  usePicking(services, armed ? { kinds: ['standard', 'construction', 'face'], standardPlanes: true } : { kinds: [], standardPlanes: false });
  useShownPicks(services, setup?.part ?? null, form?.place ? [form.place.reference] : []);
  const onClick = (item: SelectionItem | null, e?: ViewportPointer) => {
    if (!armed || !item || !setup) return;
    void (async () => {
      const kind = kindOf(services.display.getState().display, item);
      const frame = kind === 'standard' || kind === 'plane' || kind === 'face' ? await planeFrameOf(services, item) : null;
      if (!frame) {
        setHint(kind === 'face' ? 'This face is not flat' : 'Click a plane or a flat face');
        return;
      }
      const place = await pickFor(services, { part: setup.part, feature: setup.id }, item);
      if (!place) return;
      const hit = e && viewport ? viewport.planePoint(e.clientX, e.clientY, frame) : null;
      setHint(null);
      setArmed(false);
      update({ place, position: [hit ? dragged(hit.uv[0]) : '0', hit ? dragged(hit.uv[1]) : '0', '0'] });
    })();
  };

  // The gizmo on the origin, in the frame of the plane it is on.
  const [planeFrame] = usePlaneFrame(services, setup?.part ?? null, form?.place?.reference ?? null);
  const at = form ? parseTriple(form.position) : null;
  const turned = form ? parseTriple(form.rotation) : null;
  const shown =
    at && turned
      ? form?.place
        ? planeFrame
          ? worldOf(planeFrame, { position: at, rotation: quaternionFromAngles(...turned) }, form.flip)
          : null
        : placementOf(at, turned)
      : null;
  const dragging = usePlacementGizmo(viewport, shown, handle, (p) =>
    setForm((f) => {
      if (!f) return f;
      const local = f.place && planeFrame ? offsetOf(planeFrame, p, f.flip) : null;
      return {
        ...f,
        position: (local ? local.position : p.position).map(dragged) as [string, string, string],
        rotation: anglesOf(local ? local.rotation : p.rotation).map(dragged) as [string, string, string],
      };
    }),
  );
  useClicks(services, viewport, onClick, dragging);
  useTreeClicks(services, onClick);

  if (!setup || !form) return null;
  const problem = jointOriginProblem(form);
  const confirm = () => {
    if (problem) return setHint(problem);
    const written = editor.transaction(request.row ? 'Edit joint origin' : 'Add joint origin', () =>
      commands().map((c) => editor.dispatch(c)),
    );
    const bad = written.find((r) => !r.ok);
    if (bad && !bad.ok) return setHint(bad.error.message);
    close();
  };
  const axis = (i: number, label: string, unit: string, key: 'position' | 'rotation') => (
    <ExprField
      key={`${key}${i}`}
      label={label}
      value={form[key][i] as string}
      unit={unit}
      onChange={(text) =>
        setForm((f) => {
          if (!f) return f;
          const next = [...f[key]] as [string, string, string];
          next[i] = text;
          return { ...f, [key]: next };
        })
      }
      onEnter={confirm}
    />
  );
  return (
    <PanelCard title="Joint Origin" icon={<Crosshair size={14} color={H.indigo} />} onClose={close}>
      <ExprField label="Name" value={form.name} onChange={(name) => update({ name })} onEnter={confirm} />
      <PickList
        label="Place on"
        single
        items={form.place ? [form.place] : []}
        armed={armed}
        onArm={() => setArmed(true)}
        onRemove={() => update({ place: null, flip: false })}
        empty={armed ? 'Click a plane or a flat face' : "The part's origin"}
      />
      {form.place && <Check label="Flip" checked={form.flip} onChange={(flip) => update({ flip })} />}
      {axis(0, form.place ? 'X on the face' : 'X', 'mm', 'position')}
      {axis(1, form.place ? 'Y on the face' : 'Y', 'mm', 'position')}
      {axis(2, form.place ? 'Offset' : 'Z', 'mm', 'position')}
      {(['X', 'Y', 'Z'] as const).map((a, i) => axis(i, `Rotation ${a}`, 'deg', 'rotation'))}
      <ToggleRow
        label="Handle"
        value={handle}
        options={[
          { id: 'translate', label: 'Move' },
          { id: 'rotate', label: 'Rotate' },
        ]}
        onChange={setHandle}
      />
      <ErrorLine message={hint} />
      <Actions onCancel={close} onOk={confirm} />
    </PanelCard>
  );
}
