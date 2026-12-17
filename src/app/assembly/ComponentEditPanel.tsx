/**
 * Edit Component: the panel that edits an inserted component's public
 * parameter values, its configuration row, where it is placed and, for one
 * derived into a part, its operation and the bodies it brings in; the
 * viewport previews the edit, OK writes it at once as one undo step and
 * closes, the pose it solves to following into that step; Cancel and Escape
 * write nothing.
 *
 * Opened on `request.feature`: an instance id with its assembly in
 * `request.from`, or a derive feature id.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Puzzle } from 'lucide-react';
import { ComponentParameters } from './ComponentParameters';
import type { PanelProps } from '../AppShell';
import { useDocument } from '../hooks';
import { Actions, Check, ErrorLine, PanelCard, PickList, Row, Section, ToggleRow } from '../modeling/panelKit';
import { candidateOf, writeSolved } from './commit';
import {
  componentEditCommands,
  ORIGIN,
  editProblem,
  readComponentEdit,
  resolvedValues,
  type ComponentEdit,
  type ComponentSite,
  type DeriveOperation,
  type PlacementEdit,
} from './componentEdit';
import { DeriveBodies } from './DeriveBodies';
import type { Json } from '@tweakcad/editor';
import { findFeature, partOfFeature } from '../features';
import { sourceJointOrigins, sourceKey, sourceOfFrom } from './derive';
import { MateSelect } from './MateSelect';
import { TARGET_PICKING, TargetBodies, toggleTarget } from '../modeling/TargetBodies';
import { useClicks, usePicking, useShownPicks, useTreeClicks } from '../modeling/usePanel';
import type { SelectionItem } from '../selection';
import { usePlacementGizmo, type GizmoMode } from '../modeling/usePlacementGizmo';
import { anglesOf, parseTriple, placementOf, quaternionFromAngles, tidy } from './placement';
import { clickedOffset, offsetOf, worldOf } from './facePlacement';
import { usePlaneFrame } from '../modeling/PrimitivePanel';
import { placeOn, shownConstruction } from '../modeling/picks';
import type { ViewportPointer } from '../viewport/Viewport';

/** A gizmo's drag written to a field: to 0.01 mm or 0.01°. */
const dragged = (n: number): string => tidy(Math.round(n * 100) / 100);
import { T } from '../theme/tokens';
import { H } from '../theme/hues';

/** Milliseconds a change waits before the preview follows it. */
const PREVIEW_DELAY = 150;

const OPERATIONS: { id: DeriveOperation; label: string }[] = [
  { id: 'new', label: 'New' },
  { id: 'join', label: 'Join' },
  { id: 'cut', label: 'Cut' },
];

export function ComponentEditPanel({ services, request, close, viewport }: PanelProps) {
  const { editor, scheduler } = services;
  const site = useMemo<ComponentSite | null>(() => {
    if (!request.feature) return null;
    return request.from ? { assembly: request.from, instance: request.feature } : { feature: request.feature };
  }, [request]);
  const initial = useMemo(() => (site ? readComponentEdit(editor.document, site) : null), [editor, site]);
  const [edit, setEdit] = useState<ComponentEdit | null>(initial);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initial) close();
  }, [initial, close]);

  // Once OK has written the edit, the preview is not set again before the panel closes.
  const committing = useRef(false);
  const doc = useDocument(editor);

  // A derive's target bodies: a click on a body of its part adds it or drops it while the list is armed.
  const [armed, setArmed] = useState<'place' | 'mate' | 'targets' | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const derivePart = site && 'feature' in site ? partOfFeature(editor.document, site.feature) : null;
  const targeting = armed === 'targets' && derivePart !== null && !!edit?.targets && edit.operation !== 'new';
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
  useShownPicks(services, derivePart, [
    ...(edit?.place ? [edit.place.reference] : []),
    ...(edit?.targets && edit.operation !== 'new' ? edit.targets.map((t) => t.reference) : []),
  ]);
  const onClick = (item: SelectionItem | null, e?: ViewportPointer) => {
    if (!item || !site || !('feature' in site) || !derivePart) return;
    if (armed === 'place') {
      // A plane or a flat face: the component stands on it where it was clicked.
      const feature = site.feature;
      void placeOn(services, { part: derivePart, feature }, item).then((r) => {
        if (!r) return;
        if ('hint' in r) {
          setHint(r.hint);
          return;
        }
        const place = r.place;
        const position = clickedOffset(e && viewport ? viewport.planePoint(e.clientX, e.clientY, r.frame) : null);
        setHint(null);
        setArmed(null);
        setEdit((now) =>
          now?.placement
            ? {
                ...now,
                place,
                placement: { position, rotation: now.placement.rotation },
              }
            : now,
        );
      });
      return;
    }
    if (armed === 'mate') {
      // A face of the component's previewed bodies: the frame of the source that meets the placement.
      const sourceReference = services.client.sourceReference;
      if (!('key' in item) || !sourceReference) return;
      void sourceReference
        .call(services.client, { part: derivePart, feature: site.feature }, item.key)
        .then((picked) => {
          if (!picked) {
            setHint("Click a face of the component's bodies");
            return;
          }
          setHint(null);
          setArmed(null);
          setEdit((now) =>
            now
              ? {
                  ...now,
                  mate: { frame: { reference: picked.reference, names: picked.names, label: 'Face of the component' } },
                }
              : now,
          );
        });
      return;
    }
    if (!targeting) return;
    void toggleTarget(services, { part: derivePart, feature: site.feature }, item).then((r) => {
      if ('hint' in r) setHint(r.hint);
      else {
        setHint(null);
        setEdit((now) => (now?.targets ? { ...now, targets: r.toggle(now.targets) } : now));
      }
    });
  };
  // The gizmo on the placement, when its fields read as numbers.
  const [handle, setHandle] = useState<GizmoMode>('translate');
  const at = edit?.placement ? parseTriple(edit.placement.position) : null;
  const turned = edit?.placement ? parseTriple(edit.placement.rotation) : null;
  const [planeFrame] = usePlaneFrame(services, derivePart, edit?.place?.reference ?? null);
  const flip = edit?.flip ?? false;
  // On a plane the gizmo works in its frame: the fields are the offset on it and the turn before standing up.
  const shown =
    at && turned
      ? edit?.place
        ? planeFrame
          ? worldOf(planeFrame, { position: at, rotation: quaternionFromAngles(...turned) }, flip)
          : null
        : placementOf(at, turned)
      : null;
  const dragging = usePlacementGizmo(viewport, shown, handle, (p) =>
    setEdit((now) => {
      if (!now?.placement) return now;
      const local = now.place && planeFrame ? offsetOf(planeFrame, p, now.flip ?? false) : null;
      return {
        ...now,
        placement: {
          position: (local ? local.position : p.position).map(dragged) as [string, string, string],
          rotation: anglesOf(local ? local.rotation : p.rotation).map(dragged) as [string, string, string],
        },
      };
    }),
  );
  useClicks(services, viewport, onClick, dragging);
  // A construction feature's row is the plane, axis or point it shows, taken as a click on it in the view.
  useTreeClicks(services, (item) => onClick(shownConstruction(services.display.getState().display, item)));

  // An override naming what the host does not have, said in words; OK waits on it.
  const problem = useMemo(
    () => (site && edit ? editProblem(editor.document, site, edit) : null),
    // `doc` reads it again when the host's parameters change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor, site, edit, doc],
  );

  // The preview follows the fields, and the document, a moment after they change.
  useEffect(() => {
    if (!site || !edit) return;
    // The footer says the problem over any earlier refusal.
    if (problem) {
      scheduler.setPreview(null);
      return;
    }
    const timer = setTimeout(() => {
      if (committing.current) return;
      const candidate = candidateOf(
        editor.document,
        componentEditCommands(editor.document, site, edit, (kind) => editor.newId(kind)),
      );
      setError(candidate.ok ? null : candidate.message);
      scheduler.setPreview(candidate.ok ? candidate.doc : null);
    }, PREVIEW_DELAY);
    return () => clearTimeout(timer);
  }, [site, edit, editor, scheduler, doc, problem]);
  useEffect(() => () => scheduler.setPreview(null), [scheduler]);

  const resolved = useMemo(
    () => (site && edit ? resolvedValues(editor.document, site, edit) : {}),
    [editor, site, edit],
  );

  if (!site || !edit) return null;
  const update = (patch: Partial<ComponentEdit>) => setEdit({ ...edit, ...patch });
  const confirm = () => {
    if (committing.current || problem) return;
    const written = writeSolved(
      services,
      `Edit ${edit.label}`,
      componentEditCommands(editor.document, site, edit, (kind) => editor.newId(kind)),
    );
    if (!written.ok) {
      setError(written.message);
      return;
    }
    committing.current = true;
    close();
  };
  const derive = 'feature' in site;

  return (
    <PanelCard title={`Edit ${edit.label}`} icon={<Puzzle size={14} color={H.indigo} />} onClose={close} wide>
      <Row label="Component">
        <span style={styles.name} title={edit.name}>
          {edit.name}
          <span style={styles.origin}>{edit.origin}</span>
        </span>
      </Row>
      {edit.operation && (
        <ToggleRow
          label="Operation"
          value={edit.operation}
          options={OPERATIONS}
          bound={edit.operation === initial?.operation ? (edit.operationBound ?? null) : null}
          onChange={(operation) => update({ operation })}
        />
      )}
      {derivePart && edit.targets && edit.operation !== 'new' && (
        <TargetBodies
          targets={edit.targets}
          armed={armed === 'targets'}
          onArm={() => setArmed('targets')}
          onChange={(targets) => update({ targets })}
        />
      )}
      {'feature' in site && edit.items && (
        <DeriveBodies
          services={services}
          part={derivePart ?? ''}
          feature={site.feature}
          source={sourceKey(
            sourceOfFrom((findFeature(editor.document, site.feature)?.inputs as Json | undefined)?.from),
          )}
          items={edit.items}
          onChange={({ items, names }) => update({ items, names })}
        />
      )}
      {'feature' in site && edit.place !== undefined && edit.placement && (
        <PickList
          label="Place on"
          single
          items={edit.place ? [edit.place] : []}
          armed={armed === 'place'}
          onArm={() => setArmed('place')}
          onRemove={() => update({ place: null, flip: false })}
          empty={armed === 'place' ? 'Click a plane or a flat face' : "The part's origin"}
        />
      )}
      {'feature' in site && edit.mate !== undefined && (
        <MateSelect
          origins={sourceJointOrigins(
            editor.document,
            sourceOfFrom((findFeature(editor.document, site.feature)?.inputs as Json | undefined)?.from),
          )}
          mate={edit.mate}
          picking={armed === 'mate'}
          onChange={(mate) => {
            setArmed(null);
            update({ mate });
          }}
          onPick={() => setArmed('mate')}
        />
      )}
      {edit.place && <Check label="Flip" checked={edit.flip ?? false} onChange={(f) => update({ flip: f })} />}
      {edit.placement && (
        <ToggleRow
          label="Handle"
          value={handle}
          options={[
            { id: 'translate', label: 'Move' },
            { id: 'rotate', label: 'Rotate' },
          ]}
          onChange={setHandle}
        />
      )}
      {edit.placement && (
        <PlacementSection
          placement={edit.placement}
          derive={derive}
          onChange={(placement) => update({ placement })}
          onEnter={confirm}
        />
      )}
      {edit.params.length === 0 && edit.configurations.length === 0 && (
        <div style={styles.empty}>This component has no public parameters.</div>
      )}
      <ComponentParameters fields={edit} resolved={resolved} autoFocus onChange={update} onEnter={confirm} />
      <ErrorLine message={hint ?? problem ?? error} />
      <Actions onCancel={close} onOk={confirm} blocked={problem} />
    </PanelCard>
  );
}

/** Translation and rotation, X/Y/Z each, and a reset to the origin. */
function PlacementSection({
  placement,
  derive,
  onChange,
  onEnter,
}: {
  placement: PlacementEdit;
  derive: boolean;
  onChange: (p: PlacementEdit) => void;
  onEnter: () => void;
}) {
  const set = (key: keyof PlacementEdit, i: number, text: string) => {
    const next = [...placement[key]] as PlacementEdit[typeof key];
    next[i] = text;
    onChange({ ...placement, [key]: next });
  };
  const row = (key: keyof PlacementEdit, label: string, unit: string) => (
    <div style={styles.placementRow}>
      <span style={styles.placementLabel}>{label}</span>
      {(['X', 'Y', 'Z'] as const).map((axis, i) => {
        const text = placement[key][i] as string;
        const invalid =
          key === 'position' && derive ? text.trim() === '' : !Number.isFinite(text.trim() === '' ? NaN : Number(text));
        return (
          <label key={axis} style={styles.placementField}>
            <span style={styles.axis}>{axis}</span>
            <input
              type="text"
              aria-label={`${label} ${axis}`}
              value={text}
              spellCheck={false}
              onChange={(e) => set(key, i, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onEnter();
                }
              }}
              style={{ ...styles.placementInput, border: `1px solid ${invalid ? T.danger : T.borderStrong}` }}
            />
            <span style={styles.unit}>{unit}</span>
          </label>
        );
      })}
    </div>
  );
  return (
    <Section label="Placement">
      {row('position', 'Translation', 'mm')}
      {row('rotation', 'Rotation', '°')}
      <div style={styles.placementActions}>
        <button type="button" style={styles.reset} onClick={() => onChange(ORIGIN)}>
          Reset to origin
        </button>
      </div>
    </Section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  name: {
    fontSize: 12,
    color: T.textSecondary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
  },
  origin: { fontSize: 11, color: T.textMuted, fontFamily: 'ui-monospace, monospace' },
  empty: { fontSize: 11, color: T.textFaint, fontStyle: 'italic', padding: '4px 12px 8px' },
  unit: { fontSize: 11, color: T.textFaint },
  reset: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 24,
    padding: '0 8px',
    border: `1px solid ${T.border}`,
    borderRadius: 4,
    background: T.surface2,
    color: T.textSecondary,
    fontSize: 11,
    cursor: 'pointer',
  },
  placementRow: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 },
  placementLabel: { fontSize: 11, color: T.textSecondary, width: 70, flexShrink: 0 },
  placementField: { display: 'flex', alignItems: 'center', gap: 3, flex: 1, minWidth: 0 },
  axis: { fontSize: 10, color: T.textFaint, fontWeight: 600 },
  placementInput: {
    flex: 1,
    minWidth: 0,
    height: 24,
    padding: '0 5px',
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 4,
    fontSize: 12,
    fontFamily: 'monospace',
    textAlign: 'right',
    outline: 'none',
  },
  placementActions: { display: 'flex', justifyContent: 'flex-end', marginTop: 2 },
};
