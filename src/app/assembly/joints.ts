/**
 * Joint origins from picks (12.1): a flat face of an instance gives a frame
 * at the face's centre (the centre of the area its outer loop bounds, holes
 * filled, so a hole or a thread cut into it does not pull it aside) with z
 * its outward normal; a cylindrical or conical face gives a frame on its
 * axis, z along it; a spherical face gives a frame at the sphere's centre,
 * with the part's axes; a circular edge (an arc too) gives a frame at the
 * circle's centre on the flat face it bounds; a straight edge gives a frame
 * at its midpoint, z along it; a vertex gives a frame there, with the part's
 * axes; a default plane of the assembly gives that plane's frame. These are
 * the points a joint origin snaps to. The frames are attached to the
 * picked geometry by name, so they follow the parts; they are read in the
 * instance's own frame (12.2).
 *
 * With every degree of freedom at 0, `b`'s frame coincides with `a`'s. The
 * second end is flipped by default, so two faces picked with their outward
 * normals end up face to face.
 *
 * A joint made as built takes the two components, not picks. A rigid one
 * takes nothing more: each end is a fixed frame in its instance's own
 * coordinates (12.1), so the two parts keep where they stood whatever their
 * geometry does. Every other kind takes one joint origin, a pick on either
 * component, which is the joint's frame: the end on that component is
 * attached to the pick, the other end is a fixed frame in its own
 * component's coordinates where the pick stands now.
 *
 * A joint made this way can be edited afterwards (Edit Joint): its frames
 * read back into the form (ends, face to face, offsets, angle, kind, slide
 * axis and limits), and the edit rewrites the joint and the joint origins
 * whose end changed.
 */
import type { EditorCommand, Json } from '@tweakcad/editor';
import { bindExpression } from '@tweakcad/editor';
import {
  GRAMMAR,
  canonicalize,
  compileExpression,
  isPlainObject,
  numberNode,
  printExpression,
  printTreeOf,
  type CompiledExpression,
  type ExprRef,
  type PrintNode,
} from '@tweakcad/format';
import type { Editor } from '@tweakcad/editor';
import type { SelectionItem } from '../selection';
import type { AppServices } from '../services';
import { exprText, fieldReader, fieldText, optionOf } from '../modeling/feature';
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { IDENTITY, compose, inverse, qaxis, type Rigid } from '@tweakcad/worker/src/v2/rigid';
import { jointMotion } from '@tweakcad/worker/src/v2/poseSolve';
import {
  instanceOfPath,
  jointDofs,
  instanceLabel,
  jointOriginRow,
  jointRow,
  endInstance,
  stepsOf,
  rowsOf,
  assemblyOf,
  type JointKind,
  type SlideAxis,
} from './assembly';
import { assemblyDisplay, instanceIndex } from './focus';
import { flagReader } from '../features';

type V3 = [number, number, number];

/** One picked end of a joint. */
export interface JointEnd {
  /**
   * How the frame is attached: a flat face's centre, a round face's axis, a
   * sphere's centre, a circle's centre, a straight edge's midpoint, a
   * vertex, or a default plane; a modelled thread's axis at the thread's
   * middle (`thread`), or where it meets a flat face it ends on
   * (`threadEnd`); or a whole component (`instance`), its own coordinates.
   */
  mode: 'face' | 'axis' | 'thread' | 'threadEnd' | 'sphere' | 'circle' | 'edge' | 'vertex' | 'standard' | 'instance';
  /** The supports to write, in order, with the names they need. */
  supports: Json[];
  names: Json;
  /**
   * For a face read from a joint written on its plane at a fixed point (mm,
   * in the face's placement frame): kept so, until the face is picked again.
   * A face picked now has none: it is attached at the face's centre.
   */
  centre?: [number, number];
  /** The display index of the instance it lies on; null for the assembly's own default geometry. */
  index: number | null;
  /** A component end's instance path (9.1): the instance of the assembly, with its copy steps. */
  instance?: Json;
  label: string;
}

const sub = (a: readonly number[], b: readonly number[]): V3 => [
  (a[0] as number) - (b[0] as number),
  (a[1] as number) - (b[1] as number),
  (a[2] as number) - (b[2] as number),
];
const dot = (a: readonly number[], b: readonly number[]) =>
  (a[0] as number) * (b[0] as number) + (a[1] as number) * (b[1] as number) + (a[2] as number) * (b[2] as number);

/** A length as a joint end's place says it: to a hundredth of a millimetre. */
const mm = (v: number) => `${Number(v.toFixed(2))} mm`;

/**
 * Where an axis end sits along its axis, in words: an axis is attached at
 * its face's centre of mass, so it moves as the face grows at either end;
 * a thread's at the thread's middle. Null for any other end, or a face with
 * no length along its axis to say.
 */
export async function axisPlace(services: AppServices, assembly: string, end: JointEnd): Promise<string | null> {
  if (end.mode === 'thread') return threadPlace(services, assembly, end);
  const record = end.mode === 'axis' && isPlainObject(end.supports[0]) ? end.supports[0].entity : null;
  if (!isPlainObject(record)) return null;
  const found = await services.client.resolve(record as never, { assembly }).catch(() => null);
  const key = found?.outcome === 'same' && found.keys.length === 1 ? found.keys[0] : undefined;
  const m = key === undefined ? undefined : (await services.client.properties(key))?.measures;
  if (!m?.axis || !m.centroid || !m.vertices || m.vertices.length < 2) return null;
  const along = m.vertices.map((v) => dot(v, m.axis as readonly number[]));
  const [lo, hi] = [Math.min(...along), Math.max(...along)];
  const at = dot(m.centroid, m.axis);
  if (hi - lo < 1e-6) return null;
  const [near, far] = [Math.min(at - lo, hi - at), Math.max(at - lo, hi - at)];
  return far - near < 0.005
    ? `At the middle of its face, ${mm(near)} from each end`
    : `${mm(near)} and ${mm(far)} from its face's ends`;
}

/** Where a thread end sits: at the thread's middle, half its length from each end. */
async function threadPlace(services: AppServices, assembly: string, end: JointEnd): Promise<string | null> {
  const record = isPlainObject(end.supports[0]) ? end.supports[0].entity : null;
  if (!isPlainObject(record)) return null;
  const found = await services.client.resolve(record as never, { assembly }).catch(() => null);
  // The face as its instance shows it, in its part's build.
  const key = found?.outcome === 'same' ? found.instances?.find((i) => i.index === end.index)?.key : undefined;
  const thread = key === undefined ? null : await services.client.threadAt?.(key);
  return thread ? `At the middle of its thread, ${mm((thread.hi - thread.lo) / 2)} from each end` : null;
}

/**
 * The joint end a click gives, or why it gives none. Every support it
 * writes must name one entity of the assembly, as the build will look it
 * up: a pick that names none or several (a sphere's pole, where seam edges
 * meet) is refused here, not left to fail when the joint builds.
 */
export async function jointEnd(
  services: AppServices,
  item: SelectionItem,
  label: string,
): Promise<JointEnd | { problem: string }> {
  const end = await pickedEnd(services, item, label);
  if ('problem' in end || !('key' in item) || !item.instance) return end;
  for (const support of end.supports) {
    const record = isPlainObject(support) && isPlainObject(support.entity) ? support.entity : null;
    if (!record) continue;
    const found = await services.client.resolve(record as never, { assembly: item.instance.assembly });
    if (found.outcome !== 'same' || found.keys.length !== 1)
      return { problem: 'That pick cannot be told apart from others; click another face, edge or vertex' };
  }
  return end;
}

/**
 * The component a click lies on, as a joint end: the instance of the
 * assembly the clicked shape is placed by (for a shape inside a
 * sub-assembly, the sub-assembly's instance), or why there is none.
 */
export function componentEnd(doc: Json, display: Display | null, item: SelectionItem): JointEnd | { problem: string } {
  if (!('key' in item) || !item.instance) return { problem: 'Click a component' };
  const { assembly, index } = item.instance;
  return componentAt(doc, display, assembly, index) ?? { problem: 'Click a component' };
}

/** The component end of the instance shown at `index` of `assembly`; null where none is shown there. */
export function componentAt(doc: Json, display: Display | null, assembly: string, index: number): JointEnd | null {
  const shown = assemblyDisplay(display, assembly)?.instances[index];
  const steps = isPlainObject(shown?.path) && Array.isArray(shown.path.path) ? (shown.path.path as Json[]) : [];
  // The assembly's own instance and its copy steps, up to the next instance step (one inside a sub-assembly).
  const next = steps.findIndex((step, i) => i > 0 && isPlainObject(step.instance));
  const own = next < 0 ? steps : steps.slice(0, next);
  const first = own[0];
  if (!isPlainObject(first?.instance)) return null;
  const id = String(first.instance.id);
  const asm = assemblyOf(doc, assembly);
  const copied = own.length > 1;
  return {
    mode: 'instance',
    supports: [],
    names: {},
    index,
    instance: { path: own },
    label: asm ? `${instanceLabel(doc, asm, id)}${copied ? ' (copy)' : ''}` : 'Component',
  };
}

/** Whether two joint ends lie on the same instance: picks on one shown instance, or the same component. */
export const sameInstance = (a: JointEnd, b: JointEnd): boolean =>
  (a.index !== null && a.index === b.index) ||
  (a.mode === 'instance' && b.mode === 'instance' && canonicalize(a.instance) === canonicalize(b.instance));

/**
 * Why a pick cannot be the form's `slot` end: it lies on the instance the
 * other end lies on, which a joint cannot join to itself; null when it can.
 * `label` names the instance picked.
 */
export function pickRefusal(
  form: Pick<JointForm, 'first' | 'second'>,
  slot: 'first' | 'second',
  end: JointEnd,
  label: string,
): string | null {
  const other = slot === 'first' ? form.second : form.first;
  if (!other || !sameInstance(end, other)) return null;
  return `${label} is already ${slot === 'first' ? 'Component 2' : 'Component 1'}: click another component`;
}

/** Whether a form's ends are whole components: a joint as built. */
export const joinsComponents = (form: Pick<JointForm, 'asBuilt'>): boolean => form.asBuilt === true;

/** Whether a form takes a joint origin: a joint as built of any kind but rigid. */
export const asksOrigin = (form: Pick<JointForm, 'kind' | 'asBuilt'>): boolean =>
  form.asBuilt === true && form.kind !== 'rigid';

/** The component a joint end lies on: itself for a component end; null for the assembly's own geometry. */
function componentOf(doc: Json, display: Display | null, assembly: string, end: JointEnd): JointEnd | null {
  if (end.mode === 'instance') return end;
  return end.index === null ? null : componentAt(doc, display, assembly, end.index);
}

/** Which of the form's two components the joint origin lies on; null when neither, or nothing is picked. */
export function originSide(
  doc: Json,
  display: Display | null,
  assembly: string,
  form: Pick<JointForm, 'first' | 'second' | 'origin'>,
): 'first' | 'second' | null {
  const holder = form.origin ? componentOf(doc, display, assembly, form.origin) : null;
  if (!holder) return null;
  const key = canonicalize(holder.instance);
  const on = (end: JointEnd | null) => {
    const component = end ? componentOf(doc, display, assembly, end) : null;
    return !!component && canonicalize(component.instance) === key;
  };
  return on(form.first) ? 'first' : on(form.second) ? 'second' : null;
}

/**
 * `patch` with the form's ends made to fit it: as built, each picked end
 * becomes the component it lies on, and a joint origin on neither component,
 * or on a rigid joint, is cleared; otherwise a component end and the joint
 * origin are cleared, to be picked again.
 */
export function fitEnds(
  doc: Json,
  display: Display | null,
  assembly: string,
  form: JointForm,
  patch: Partial<JointForm>,
): Partial<JointForm> {
  const next = { ...form, ...patch };
  const whole = joinsComponents(next);
  const fit = (end: JointEnd | null): JointEnd | null => {
    if (!end || whole === (end.mode === 'instance')) return end;
    return whole ? componentOf(doc, display, assembly, end) : null;
  };
  const first = fit(next.first);
  const second = fit(next.second);
  const kept = next.origin ?? null;
  const origin =
    kept && asksOrigin(next) && originSide(doc, display, assembly, { first, second, origin: kept }) ? kept : null;
  return {
    ...patch,
    ...(first !== next.first ? { first } : {}),
    ...(second !== next.second ? { second } : {}),
    ...(origin !== kept ? { origin } : {}),
  };
}

/**
 * Why a pick cannot be the joint origin: it lies on neither component, or
 * they are not both picked yet; null when it can. `label` names the instance
 * picked.
 */
export function originRefusal(
  doc: Json,
  display: Display | null,
  assembly: string,
  form: Pick<JointForm, 'first' | 'second'>,
  end: JointEnd,
  label: string,
): string | null {
  if (!form.first || !form.second) return 'Click the two components first, then the joint origin on either';
  if (originSide(doc, display, assembly, { ...form, origin: end })) return null;
  return `${label} is neither component: click a face, an edge or a vertex of ${form.first.label} or ${form.second.label}`;
}

/**
 * The joint end a pick on a modelled thread gives (a flank, a root, a
 * piece of the threaded bore or shaft between its turns, a helical or
 * straight edge between them), as a plain bore gives its axis: at the
 * middle of the thread, wherever along it the click lands, as a pick on a
 * bore's round face sits at the face's middle; or, for an edge where the
 * thread meets a flat face square to its axis (the face a hole's thread
 * opens through, a floor, a shaft's tip), where the axis meets that face,
 * its outward normal the end's z, as a bore's circle gives. The thread is
 * the one its names give (9.4), not the feature the entity is shown as made
 * by: a later feature that rebuilds the body makes the thread's edges anew.
 * The end is written on a face the thread's names name. Null for a pick
 * not on a modelled thread, a round face past the thread's ends among them
 * (the plain stretch of a bore threaded part way).
 */
async function threadAxis(services: AppServices, item: SelectionItem, label: string): Promise<JointEnd | null> {
  if (!('key' in item) || !item.instance) return null;
  const thread = await services.client.threadAt?.(item.key);
  if (!thread) return null;
  const { instance } = item;
  const face = await services.pick({ key: thread.face, instance });
  if (!face || 'region' in face) return null;
  // An edge where the thread meets a flat face square to its axis: the end is on that face.
  if (services.display.getState().display?.entities[item.key]?.kind === 'edge') {
    for (const key of (await services.client.neighbours?.(item.key)) ?? []) {
      const m = (await services.client.properties(key))?.measures;
      if (m?.surface !== 'plane' || !m.normal || !squareTo(thread.direction, m.normal)) continue;
      const flat = await services.pick({ key, instance });
      if (!flat || 'region' in flat) continue;
      return {
        mode: 'threadEnd',
        supports: [face.reference, flat.reference],
        names: { ...face.names, ...flat.names },
        index: instance.index,
        label: `Thread end of ${label}`,
      };
    }
  }
  return {
    mode: 'thread',
    supports: [face.reference],
    names: face.names,
    index: instance.index,
    label: `Axis of ${label}`,
  };
}

/** Whether a face normal is square to an axis, as the `threadAxis` mode takes it: within 1e-6 rad. */
const squareTo = (axis: readonly number[], normal: readonly number[]) => {
  const [a0, a1, a2] = axis as [number, number, number];
  const [n0, n1, n2] = normal as [number, number, number];
  return Math.hypot(a1 * n2 - a2 * n1, a2 * n0 - a0 * n2, a0 * n1 - a1 * n0) <= 1e-6;
};

/** The joint end a click names, before it is checked to resolve. */
async function pickedEnd(
  services: AppServices,
  item: SelectionItem,
  label: string,
): Promise<JointEnd | { problem: string }> {
  if ('standard' in item) {
    return {
      mode: 'standard',
      supports: [{ standard: { name: item.standard } }],
      names: {},
      index: null,
      label: `${item.standard.toUpperCase()} plane`,
    };
  }
  if (!('key' in item) || !item.instance) return { problem: 'Click a face, an edge or a vertex of an instance' };
  const info = services.display.getState().display?.entities[item.key];
  const index = item.instance.index;
  if (info?.kind === 'face') {
    const properties = await services.client.properties(item.key);
    const surface = properties?.measures.surface;
    if (surface === 'cylinder' || surface === 'cone') {
      const thread = await threadAxis(services, item, label);
      if (thread) return thread;
      const picked = await services.pick(item);
      if (!picked || 'region' in picked) return { problem: 'That face is no longer shown; click it again' };
      return {
        mode: 'axis',
        supports: [picked.reference],
        names: picked.names,
        index,
        label: `Axis of ${label}`,
      };
    }
    if (surface === 'sphere') {
      const picked = await services.pick(item);
      if (!picked || 'region' in picked) return { problem: 'That face is no longer shown; click it again' };
      return { mode: 'sphere', supports: [picked.reference], names: picked.names, index, label: `Centre of ${label}` };
    }
    if (surface !== 'plane') {
      const thread = await threadAxis(services, item, label);
      if (thread) return thread;
      return {
        problem: 'This face is not flat, cylindrical, conical or spherical; click one that is, an edge or a vertex',
      };
    }
    const picked = await services.pick(item);
    if (!picked || 'region' in picked) return { problem: 'That face is no longer shown; click it again' };
    // Attached to the face's centre, which the build finds again wherever the face goes (on a threaded tip, the thread's axis).
    return { mode: 'face', supports: [picked.reference], names: picked.names, index, label: `Face of ${label}` };
  }
  if (info?.kind === 'vertex') {
    const picked = await services.pick(item);
    if (!picked || 'region' in picked) return { problem: 'That vertex is no longer shown; click it again' };
    return { mode: 'vertex', supports: [picked.reference], names: picked.names, index, label: `Vertex of ${label}` };
  }
  if (info?.kind === 'edge') {
    const properties = await services.client.properties(item.key);
    if (properties?.measures.curve === 'line') {
      // A straight edge between a thread's patches gives the thread's axis, as its faces do.
      const thread = await threadAxis(services, item, label);
      if (thread) return thread;
      const picked = await services.pick(item);
      if (!picked || 'region' in picked) return { problem: 'That edge is no longer shown; click it again' };
      return { mode: 'edge', supports: [picked.reference], names: picked.names, index, label: `Midpoint of ${label}` };
    }
    // An arc's centre too, which its measures leave out.
    const centre = properties?.circle?.center;
    if (!centre) {
      const thread = await threadAxis(services, item, label);
      if (thread) return thread;
      return { problem: 'This edge is neither straight nor round; click a straight or round edge, or a face' };
    }
    const faces = (await services.client.neighbours?.(item.key)) ?? [];
    let flat: number | null = null;
    for (const f of faces) {
      const fm = (await services.client.properties(f))?.measures;
      if (
        fm?.surface === 'plane' &&
        fm.normal &&
        fm.centroid &&
        Math.abs(dot(sub(centre, fm.centroid), fm.normal)) < 1e-6
      ) {
        flat = f;
        break;
      }
    }
    if (flat === null) return { problem: 'This round edge bounds no flat face; click a flat face instead' };
    const face = await services.pick({ key: flat, instance: item.instance });
    const edge = await services.pick(item);
    if (!face || 'region' in face || !edge || 'region' in edge)
      return { problem: 'That edge is no longer shown; click it again' };
    return {
      mode: 'circle',
      supports: [face.reference, edge.reference],
      names: { ...face.names, ...edge.names },
      index,
      label: `Circle of ${label}`,
    };
  }
  return { problem: 'Click a face, an edge or a vertex of an instance' };
}

/** A number field's text as a number, or null. */
export function numberOf(text: string): number | null {
  const t = text.trim();
  if (t === '') return 0;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** The attachment mode (7.3) each kind of joint end is written with. */
const ATTACH_MODES: Record<Exclude<JointEnd['mode'], 'instance'>, string> = {
  face: '"faceCenter"',
  axis: '"faceAxis"',
  thread: '"threadAxis"',
  threadEnd: '"threadAxis"',
  sphere: '"center"',
  circle: '"planeAtPoint"',
  edge: '"edgeMidpoint"',
  vertex: '"point"',
  standard: '"plane"',
};

/** A number as a literal, to a billionth: what a frame computed from where parts stand is written with. */
const fine = (n: number) => Math.round(n * 1e9) / 1e9 + 0;

/**
 * A rigid motion as a placement value's tree: its translation in mm, then a
 * turn about an axis (12.1), the axis z for no turn.
 */
function placementTree(p: Rigid): PrintNode {
  const [x, y, z, w] = p.rotation;
  const half = Math.acos(Math.min(1, Math.abs(w)));
  const s = Math.sin(half);
  const sign = w < 0 ? -1 : 1;
  const axis = s < 1e-12 ? [0, 0, 1] : [(sign * x) / s, (sign * y) / s, (sign * z) / s];
  const degrees = s < 1e-12 ? 0 : (2 * half * 180) / Math.PI;
  return call(
    'placement',
    call('vector', ...p.position.map((c) => signed(fine(c), 'mm'))),
    call('rotate', call('vector', ...axis.map((c) => signed(fine(c)))), signed(fine(degrees), 'deg')),
  );
}

/** A field's expression as bound and stored: its text and the names it refers to. */
export interface BoundField {
  text: string;
  refs: Json;
}

const call = (name: string, ...args: PrintNode[]): PrintNode => ({ kind: 'call', name, args });

/** A number in `unit` as a literal, a negative one written with its minus. */
const signed = (n: number, unit?: string): PrintNode =>
  n < 0 ? { kind: 'unary', op: '-', operand: numberNode(String(-n), unit) } : numberNode(String(n), unit);

type Node = CompiledExpression['ast'];

const astOf = (text: string, refs: Json): Node =>
  compileExpression({ text, grammar: GRAMMAR, refs: refs as Record<string, ExprRef> }).ast;

const treeOf = (field: BoundField): PrintNode => printTreeOf(astOf(field.text, field.refs), field.text);

const value = (editor: Editor, text: string, refs: Json = {}): Json => ({
  id: editor.newId('val'),
  def: { expr: { text, grammar: GRAMMAR, refs } },
});

/** A joint end's offsets along its frame's axes, and its turn about z: each an expression. */
export interface EndOffsets {
  offsetX?: BoundField | undefined;
  offsetY?: BoundField | undefined;
  offset?: BoundField | undefined;
  angle?: BoundField | undefined;
}

/**
 * The attached frame of a joint end, moved along its x, y and z by the
 * `offsetX`, `offsetY` and `offset` expressions and turned about its z by
 * the `angle` expression: the offset is a placement whose translation and
 * turn are those expressions. A face end kept at a fixed point of its
 * plane adds the offsets to that point's coordinates.
 */
export function endFrame(editor: Editor, end: JointEnd, o: EndOffsets & { flip?: boolean; placed?: Rigid } = {}): Json {
  // A component's end: a placement in its own coordinates, its origin unless placed.
  if (end.mode === 'instance')
    return {
      fixed: {
        placement: value(editor, printExpression(placementTree(o.placed ?? IDENTITY))),
        instance: end.instance as Json,
      },
    };
  const [u, v] = end.mode === 'face' ? (end.centre ?? [0, 0]) : [0, 0];
  const along = (centre: number, field: BoundField | undefined): PrintNode => {
    if (!field) return signed(centre, 'mm');
    return centre === 0 ? treeOf(field) : { kind: 'binary', op: '+', left: signed(centre, 'mm'), right: treeOf(field) };
  };
  const placement = o.placed
    ? placementTree(o.placed)
    : call(
        'placement',
        call('vector', along(u, o.offsetX), along(v, o.offsetY), o.offset ? treeOf(o.offset) : numberNode('0', 'mm')),
        call(
          'rotate',
          call('vector', numberNode('0'), numberNode('0'), numberNode('1')),
          o.angle ? treeOf(o.angle) : numberNode('0', 'deg'),
        ),
      );
  const refs = { ...o.offsetX?.refs, ...o.offsetY?.refs, ...o.offset?.refs, ...o.angle?.refs };
  return {
    attach: {
      support: end.supports,
      mode: value(editor, end.mode === 'face' && end.centre ? '"plane"' : ATTACH_MODES[end.mode]),
      offset: value(editor, printExpression(placement), refs),
      flip: value(editor, o.flip ? 'true' : 'false'),
    },
  };
}

/**
 * The Joint panel's form, in its picks' order (Component 1 and 2).
 * The first component is the one the joint moves: its values are the first
 * end's motion in the second end's frame, and the offsets, the angle and
 * the flip move it. Only `jointCommands`, `editCommands` and `readJoint`
 * map the picks to the joint's ends (12.1): the first is `b`, the second
 * `a`, whose frame is the joint's and holds the offsets and the angle.
 */
export interface JointForm {
  kind: JointKind;
  /** Component 1: where the instance the joint moves joins. */
  first: JointEnd | null;
  /** Component 2: where it joins. */
  second: JointEnd | null;
  /** The first end is turned to face the second. */
  flip: boolean;
  /** How far the first component is moved along the second end's x and y, as expressions. */
  offsetX: string;
  offsetY: string;
  /** Along its z. */
  offset: string;
  /** How far it is turned about that z. */
  angle: string;
  /** The axis of the joint frame a slider slides along, or a pin-slot's slot runs along (x or y). */
  slide: SlideAxis;
  /** Limits per degree of freedom, as expressions; both empty: free. */
  limits: Record<string, { min: string; max: string }>;
  /**
   * As built: the parts stay where they stand. The two ends are the two
   * components; every kind but rigid also takes the joint origin (`origin`),
   * whose frame is the joint's whichever component it lies on. The end on the
   * other component is put there where the parts stand now (`asBuiltOffset`),
   * so every degree of freedom starts at 0.
   */
  asBuilt?: boolean;
  /** As built, every kind but rigid: the joint origin, a pick on either component. */
  origin?: JointEnd | null;
  /** That end's placement, with the picks it was worked out for. */
  built?: Built;
  /** The joint the form edits, as it read back; absent for a new joint. */
  editing?: JointEditing;
}

/**
 * An as-built joint's placed end and the picks it belongs to. With a joint
 * origin, `on` names the component it lies on, and `offset` places the
 * other component's end, in that component's own coordinates; with none (a
 * rigid joint), `offset` places the first component's end.
 */
export interface Built {
  first: JointEnd;
  second: JointEnd;
  origin?: JointEnd;
  on?: 'first' | 'second';
  offset: Rigid;
  /**
   * For a joint being edited, the kind and slide axis the offset was worked
   * out for: when they are the joint's own, the offset keeps its current
   * values where the parts stand; otherwise its values start at 0.
   */
  motion?: { kind: JointKind; slide: SlideAxis | undefined };
}

/**
 * The as-built offset of `form`, when it was worked out for the ends picked
 * now and, on an edited joint, for its kind and slide axis now.
 */
export const builtOffset = (form: JointForm): Rigid | undefined =>
  form.asBuilt &&
  form.built &&
  form.built.first === form.first &&
  form.built.second === form.second &&
  (form.built.origin ?? null) === (form.origin ?? null) &&
  (!form.built.motion || (form.built.motion.kind === form.kind && form.built.motion.slide === slideOf(form)))
    ? form.built.offset
    : undefined;

/** A joint being edited: its row, the joint origins of its first and second ends, and the form it read back as. */
export interface JointEditing {
  joint: string;
  first: string;
  second: string;
  read: {
    first: JointEnd;
    second: JointEnd;
    flip: boolean;
    offsetX: string;
    offsetY: string;
    offset: string;
    angle: string;
    asBuilt: boolean;
    origin?: JointEnd;
    built?: Built;
    /** The expression the second end's flip is stored as, when it is not a literal. */
    flipBound?: string;
  };
}

/** The number a literal in `unit` (or a negated one) states; null for anything else. */
function literalIn(node: Node, source: string, unit: string | undefined): number | null {
  if (node.kind === 'unary' && node.op === '-') {
    const n = literalIn(node.operand, source, unit);
    return n === null ? null : -n;
  }
  if (node.kind !== 'number') return null;
  const tree = printTreeOf(node, source);
  return tree.kind === 'number' && tree.unit === unit ? Number(tree.digits) : null;
}

const callOf = (node: Node | undefined, name: string, arity: number) =>
  node?.kind === 'call' && node.name === name && node.args.length === arity ? node.args : null;

/**
 * A joint origin's offset as `endFrame` writes it, read from its expression
 * tree: the x, y and z of its position, and its angle; null for an offset
 * written another way.
 */
function readOffset(
  offset: unknown,
): { x: Node; y: Node; offset: Node; angle: Node; text: string; turned: boolean } | null {
  const text = exprText(offset);
  const expr = isPlainObject(offset) && isPlainObject(offset.def) ? offset.def.expr : undefined;
  const refs = isPlainObject(expr) && isPlainObject(expr.refs) ? expr.refs : {};
  let root: Node;
  try {
    root = astOf(text, refs);
  } catch {
    return null;
  }
  const [at, turn] = callOf(root, 'placement', 2) ?? [];
  const [x, y, z] = callOf(at, 'vector', 3) ?? [];
  const [axis, angle] = callOf(turn, 'rotate', 2) ?? [];
  const direction = callOf(axis, 'vector', 3)?.map((n) => literalIn(n, text, undefined));
  if (!x || !y || !z || !angle || !direction || direction.some((c) => c === null)) return null;
  // Turned about another axis than z: an as-built end's offset.
  return { x, y, offset: z, angle, text, turned: direction.join() !== '0,0,1' };
}

/**
 * One coordinate of an end's offset position: on a face's plane at a fixed
 * point (`centred`), that point's coordinate, a literal, plus the offset
 * along the axis, as `endFrame` writes them; otherwise all offset. Null
 * for a coordinate written another way.
 */
function splitCoordinate(node: Node, text: string, centred: boolean): { centre: number; offset: Node | null } | null {
  if (!centred) return { centre: 0, offset: node };
  const whole = literalIn(node, text, 'mm');
  if (whole !== null) return { centre: whole, offset: null };
  if (node.kind !== 'binary' || node.op !== '+') return null;
  const centre = literalIn(node.left, text, 'mm');
  return centre === null ? null : { centre, offset: node.right };
}

/** A placement value of literals only, as `placementTree` writes it: the rigid motion it states; null for anything else. */
function readPlacement(offset: unknown): Rigid | null {
  const text = exprText(offset);
  let root: Node;
  try {
    root = astOf(text, {});
  } catch {
    return null;
  }
  const [at, turn] = callOf(root, 'placement', 2) ?? [];
  const position = callOf(at, 'vector', 3)?.map((n) => literalIn(n, text, 'mm'));
  const [axisNode, angleNode] = callOf(turn, 'rotate', 2) ?? [];
  const axis = callOf(axisNode, 'vector', 3)?.map((n) => literalIn(n, text, undefined));
  const degrees = angleNode ? literalIn(angleNode, text, 'deg') : null;
  if (!position || !axis || degrees === null || [...position, ...axis].some((c) => c === null)) return null;
  const length = Math.hypot(...(axis as number[]));
  if (length === 0) return null;
  const unit = (axis as number[]).map((c) => c / length) as [number, number, number];
  return { position: position as [number, number, number], rotation: qaxis(unit, (degrees * Math.PI) / 180) };
}

/**
 * The end, offset, angle and flip a joint origin's frame was written with
 * by `endFrame`; null for a frame written another way (another attachment
 * mode, a hand-written offset).
 */
function readEnd(
  doc: Json,
  display: Display | null,
  assembly: string,
  frame: unknown,
): {
  end: JointEnd;
  flip: boolean;
  offsetX: string;
  offsetY: string;
  offset: string;
  angle: string;
  moved: boolean;
  /** The whole offset, when it is literals only (an as-built end's). */
  placed: Rigid | null;
  flipBound?: string;
} | null {
  if (isPlainObject(frame) && isPlainObject(frame.fixed) && frame.fixed.instance !== undefined)
    return readComponentEnd(doc, display, assembly, frame.fixed);
  if (!isPlainObject(frame) || !isPlainObject(frame.attach)) return null;
  const attach = frame.attach;
  const supports = Array.isArray(attach.support) ? (attach.support as Json[]) : [];
  // The mode and flip as they evaluate: either may be an expression over parameters.
  const read = fieldReader(doc);
  const mode = read.choice(attach.mode);
  const bound = read.bound(attach.flip);
  const flip = bound ? optionOf(bound.value) : read.choice(attach.flip);
  const whole = readPlacement(attach.offset);
  if (flip !== 'true' && flip !== 'false') return null;
  const placed = readOffset(attach.offset);
  if (!placed) return null;
  const { text } = placed;
  // On a face's plane at a fixed point, x and y are that point plus the offsets along them.
  const sx = splitCoordinate(placed.x, text, mode === 'plane');
  const sy = splitCoordinate(placed.y, text, mode === 'plane');
  if (!sx || !sy) return null;
  const off = (node: Node | null) => (node ? literalIn(node, text, 'mm') !== 0 : false);
  // Moved off its pick: turned, shifted along any of its axes or turned about z.
  const moved =
    placed.turned ||
    off(sx.offset) ||
    off(sy.offset) ||
    literalIn(placed.offset, text, 'mm') !== 0 ||
    literalIn(placed.angle, text, 'deg') !== 0;
  // An as-built end's offset is its whole motion from its pick, the pick's centre included.
  const asBuilt = moved && whole !== null && flip === 'false';
  const [u, v] = asBuilt ? [0, 0] : [sx.centre, sy.centre];
  const printed = (node: Node) => printExpression(printTreeOf(node, text));
  const asm = assemblyOf(doc, assembly);
  const instances = rowsOf(asm, 'instances').map((r) => r.id as string);
  const id = endInstance(doc, assembly, frame, instances);
  const index = id ? instanceIndex(assemblyDisplay(display, assembly), { path: [{ instance: { id } }] }) : -1;
  const label = asm && id ? instanceLabel(doc, asm, id) : 'instance';
  const base = {
    supports,
    names: {},
    flip: flip === 'true',
    offsetX: sx.offset ? fieldText(printed(sx.offset), 'mm') : '0',
    offsetY: sy.offset ? fieldText(printed(sy.offset), 'mm') : '0',
    offset: fieldText(printed(placed.offset), 'mm'),
    angle: fieldText(printed(placed.angle), 'deg'),
    // Whether the frame is moved off its pick: anything but a zero offset and angle.
    moved,
    placed: whole,
    ...(bound ? { flipBound: bound.text } : {}),
  };
  if (supports.length === 1 && isPlainObject(supports[0]?.standard) && mode === 'plane' && u === 0 && v === 0) {
    const name = String((supports[0].standard as Json).name);
    return {
      ...base,
      end: { mode: 'standard', supports, names: {}, index: null, label: `${name.toUpperCase()} plane` },
    };
  }
  if (index < 0) return null;
  if (supports.length === 1 && isPlainObject(supports[0]?.entity) && mode === 'faceCenter' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'face', supports, names: {}, index, label: `Face of ${label}` } };
  }
  // A face end written on the face's plane at a fixed point keeps it.
  if (supports.length === 1 && isPlainObject(supports[0]?.entity) && mode === 'plane') {
    return { ...base, end: { mode: 'face', supports, names: {}, centre: [u, v], index, label: `Face of ${label}` } };
  }
  if (supports.length === 1 && isPlainObject(supports[0]?.entity) && mode === 'faceAxis' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'axis', supports, names: {}, index, label: `Axis of ${label}` } };
  }
  if (supports.length === 1 && isPlainObject(supports[0]?.entity) && mode === 'threadAxis' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'thread', supports, names: {}, index, label: `Axis of ${label}` } };
  }
  if (supports.length === 2 && mode === 'threadAxis' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'threadEnd', supports, names: {}, index, label: `Thread end of ${label}` } };
  }
  if (supports.length === 1 && isPlainObject(supports[0]?.entity) && mode === 'center' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'sphere', supports, names: {}, index, label: `Centre of ${label}` } };
  }
  if (supports.length === 2 && mode === 'planeAtPoint' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'circle', supports, names: {}, index, label: `Circle of ${label}` } };
  }
  if (supports.length === 1 && isPlainObject(supports[0]?.entity) && mode === 'edgeMidpoint' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'edge', supports, names: {}, index, label: `Midpoint of ${label}` } };
  }
  if (supports.length === 1 && isPlainObject(supports[0]?.entity) && mode === 'point' && u === 0 && v === 0) {
    return { ...base, end: { mode: 'vertex', supports, names: {}, index, label: `Vertex of ${label}` } };
  }
  return null;
}

/** A component's end, a fixed frame in its instance's coordinates, as `endFrame` writes it; null when not shown. */
function readComponentEnd(doc: Json, display: Display | null, assembly: string, fixed: Json) {
  const placed = readPlacement(fixed.placement);
  const steps = stepsOf(fixed.instance).map((s) => canonicalize(s));
  // The first instance shown inside it: the component itself, or a part of the sub-assembly it places.
  const index = (assemblyDisplay(display, assembly)?.instances ?? []).findIndex((shown) => {
    const along = stepsOf(shown.path);
    return steps.length <= along.length && steps.every((s, i) => s === canonicalize(along[i]));
  });
  const end = placed && index >= 0 ? componentAt(doc, display, assembly, index) : null;
  if (!placed || !end || canonicalize(end.instance) !== canonicalize(fixed.instance)) return null;
  const moved = placed.position.some((c) => c !== 0) || placed.rotation[3] !== 1;
  return { end, flip: false, offsetX: '0', offsetY: '0', offset: '0', angle: '0', moved, placed };
}

/**
 * The form an existing joint reads back as, for editing; null when its
 * frames were not written the way the panel writes them.
 */
export function readJoint(doc: Json, display: Display | null, assembly: string, joint: string): JointForm | null {
  const asm = assemblyOf(doc, assembly);
  const row = rowsOf(asm, 'joints').find((j) => j.id === joint);
  const kind = row?.kind as JointKind | undefined;
  const dofs = jointDofs(row?.kind, row?.slide);
  if (!row || !kind || !dofs) return null;
  const slide: SlideAxis =
    kind === 'pinSlot'
      ? row.slide === 'y'
        ? 'y'
        : 'x'
      : kind === 'slider' && (row.slide === 'x' || row.slide === 'y')
        ? row.slide
        : 'z';
  const originOf = (end: unknown) => (isPlainObject(end) && isPlainObject(end.origin) ? String(end.origin.id) : null);
  const aId = originOf(row.a);
  const bId = originOf(row.b);
  const origins = rowsOf(asm, 'jointOrigins');
  const aRow = origins.find((o) => o.id === aId);
  const bRow = origins.find((o) => o.id === bId);
  if (!aId || !bId || !aRow || !bRow) return null;
  const a = readEnd(doc, display, assembly, aRow.frame);
  const b = readEnd(doc, display, assembly, bRow.frame);
  if (!a || !b || a.flip) return null;
  // `a`, the second component's end, carries the offset and angle; `b`, the first's, only the flip. As built,
  // the joint origin's end is attached to its pick as it is, and the other is placed where it stands.
  const component = (end: JointEnd) => componentOf(doc, display, assembly, end);
  // The placed end keeps the joint's current values for its own kind and slide axis.
  const motion = { kind, slide: slideOf({ kind, slide }) };
  let ends: { first: JointEnd; second: JointEnd; origin?: JointEnd; built?: Built } | null;
  if (a.end.mode === 'instance' && b.end.mode === 'instance') {
    // Two components: a rigid joint as built.
    ends =
      a.moved || !b.placed
        ? null
        : { first: b.end, second: a.end, built: { first: b.end, second: a.end, offset: b.placed, motion } };
  } else if (a.end.mode === 'instance' || b.end.mode === 'instance') {
    // A component and the joint origin on the other.
    const on = a.end.mode === 'instance' ? 'first' : 'second';
    const [pick, placed] = on === 'first' ? [b, a] : [a, b];
    const holder = component(pick.end);
    if (kind === 'rigid' || pick.moved || !placed.placed || !holder) ends = null;
    else {
      const [first, second] = on === 'first' ? [holder, a.end] : [b.end, holder];
      ends = {
        first,
        second,
        origin: pick.end,
        built: { first, second, origin: pick.end, on, offset: placed.placed, motion },
      };
    }
  } else if (b.moved && !b.flip && b.placed !== null) {
    // As built on two picks, as joints were made before the joint origin: the second pick's frame is the joint's.
    if (kind === 'rigid')
      ends = { first: b.end, second: a.end, built: { first: b.end, second: a.end, offset: b.placed, motion } };
    else {
      const [first, second] = [component(b.end) ?? b.end, component(a.end) ?? a.end];
      ends = a.moved
        ? null
        : {
            first,
            second,
            origin: a.end,
            built: { first, second, origin: a.end, on: 'second', offset: b.placed, motion },
          };
    }
  } else ends = b.moved ? null : { first: b.end, second: a.end };
  if (!ends) return null;
  const { first, second, origin, built } = ends;
  const asBuilt = built !== undefined;
  const limits: JointForm['limits'] = {};
  const stored = isPlainObject(row.limits) ? row.limits : {};
  for (const dof of dofs) {
    const between = isPlainObject(stored[dof]) ? (stored[dof] as Json).between : undefined;
    if (!isPlainObject(between)) continue;
    const unit = dof.startsWith('t') ? 'mm' : 'deg';
    limits[dof] = { min: fieldText(exprText(between.min), unit), max: fieldText(exprText(between.max), unit) };
  }
  const { offsetX, offsetY, offset, angle } = a;
  return {
    kind,
    first,
    second,
    flip: b.flip,
    offsetX,
    offsetY,
    offset,
    angle,
    slide,
    limits,
    editing: {
      joint,
      first: bId,
      second: aId,
      read: {
        first,
        second,
        flip: b.flip,
        offsetX,
        offsetY,
        offset,
        angle,
        asBuilt,
        ...(origin ? { origin } : {}),
        ...(built ? { built } : {}),
        ...(b.flipBound !== undefined ? { flipBound: b.flipBound } : {}),
      },
    },
    ...(origin ? { origin } : {}),
    ...(built ? { asBuilt: true, built } : {}),
  };
}

/**
 * Where an as-built joint's placed end goes, so the parts stay where they
 * stand (As built), with both frames resolved by the model service; a
 * message where they do not resolve, or the joint origin lies on neither
 * component.
 *
 * With a joint origin, the end on the other component is put on the
 * origin's frame, in that component's own coordinates; with none (a rigid
 * joint), the first component's end is put on the second's.
 *
 * For a joint being edited (`edited`, with the kind and slide axis the edit
 * gives it), the placed end is put where the joint's current values hold it
 * when it keeps its kind and slide axis, so it keeps those values; with
 * another, where its values start at 0. Either way the parts do not move.
 */
export async function asBuiltOffset(
  services: AppServices,
  assembly: string,
  ends: { first: JointEnd; second: JointEnd; origin?: JointEnd | null },
  edited?: { joint: string; kind: JointKind; slide?: SlideAxis },
): Promise<{ ok: true; built: Built } | { ok: false; message: string }> {
  const editor = services.editor;
  const { first, second } = ends;
  const origin = ends.origin ?? undefined;
  const unresolved = { ok: false as const, message: 'Where the picks stand cannot be worked out; pick them again' };
  const held = heldMotion(services, assembly, edited);
  const motion = edited ? { motion: motionOf(edited) } : {};
  if (!origin) {
    const frames = await services.client.assemblyFrames?.(assembly, [
      endFrame(editor, second),
      endFrame(editor, first.centre ? { ...first, centre: [0, 0] } : first),
    ]);
    const [fa, fb] = frames ?? [];
    if (!fa || !fb) return unresolved;
    return { ok: true, built: { first, second, offset: compose(compose(inverse(fb), fa), held), ...motion } };
  }
  const on = originSide(editor.document, services.display.getState().display, assembly, { first, second, origin });
  if (!on) return { ok: false, message: 'The joint origin lies on neither component; click it again' };
  const placed = on === 'first' ? second : first;
  const frames = await services.client.assemblyFrames?.(assembly, [endFrame(editor, origin), endFrame(editor, placed)]);
  const [fo, fc] = frames ?? [];
  if (!fo || !fc) return unresolved;
  // The first end's frame is the second's moved by the values: the second's held back by them, or the first's by them.
  const offset = compose(compose(inverse(fc), fo), on === 'first' ? inverse(held) : held);
  return { ok: true, built: { first, second, origin, on, offset, ...motion } };
}

/** A joint's kind and the slide axis its row is written with. */
const motionOf = (edited: { kind: JointKind; slide?: SlideAxis }) => ({
  kind: edited.kind,
  slide: slideOf({ kind: edited.kind, slide: edited.slide ?? defaultSlide(edited.kind) }),
});

/**
 * The motion an edited joint's current values give (12.1), when the edit
 * keeps its kind and slide axis and so its values; none otherwise, as the
 * edit starts its state afresh (`editCommands`).
 */
function heldMotion(
  services: AppServices,
  assembly: string,
  edited?: { joint: string; kind: JointKind; slide?: SlideAxis },
): Rigid {
  const none: Rigid = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
  if (!edited) return none;
  const row = rowsOf(assemblyOf(services.editor.document, assembly), 'joints').find((j) => j.id === edited.joint);
  if (row?.kind !== edited.kind || row.slide !== motionOf(edited).slide) return none;
  const values = assemblyDisplay(services.display.getState().display, assembly)?.joints[edited.joint] ?? {};
  const dofs = jointDofs(row.kind, row.slide) ?? [];
  return jointMotion(
    dofs,
    dofs.map((dof) => values[dof] ?? 0),
  );
}

export function newJointForm(): JointForm {
  return {
    kind: 'revolute',
    first: null,
    second: null,
    flip: true,
    offsetX: '0',
    offsetY: '0',
    offset: '0',
    angle: '0',
    slide: 'z',
    limits: {},
  };
}

/** A field's text bound as an expression over the parameters in scope; one with no unit takes the field's. */
function bindField(editor: Editor, assembly: string, label: string, text: string, quantity: 'length' | 'angle') {
  const scope = { part: assembly, feature: '' };
  const target = { type: 'number', quantity } as const;
  const bound = bindExpression(editor.document, scope, text.trim() === '' ? '0' : text, target);
  if (!bound.ok) return { ok: false as const, message: `${label}: ${bound.message}` };
  const expr = bound.def.expr as Json;
  const field: BoundField = { text: String(expr.text), refs: (expr.refs as Json | undefined) ?? {} };
  return { ok: true as const, field, stored: bound.stored };
}

/** The form's offsets and angle as the second end is written with them; or why one does not bind. */
function boundOffsets(
  editor: Editor,
  assembly: string,
  form: JointForm,
): { ok: true; offsets: EndOffsets } | { ok: false; message: string } {
  const boundX = bindField(editor, assembly, 'Offset X', form.offsetX, 'length');
  if (!boundX.ok) return boundX;
  const boundY = bindField(editor, assembly, 'Offset Y', form.offsetY, 'length');
  if (!boundY.ok) return boundY;
  const boundOffset = bindField(editor, assembly, 'Offset Z', form.offset, 'length');
  if (!boundOffset.ok) return boundOffset;
  const boundAngle = bindField(editor, assembly, 'Angle', form.angle, 'angle');
  if (!boundAngle.ok) return boundAngle;
  // A zero offset along x or y is left out, so the frame reads as its pick's.
  const nonZero = (b: { field: BoundField; stored: unknown }) => (b.stored === 0 ? undefined : b.field);
  return {
    ok: true,
    offsets: {
      offsetX: nonZero(boundX),
      offsetY: nonZero(boundY),
      offset: boundOffset.field,
      angle: boundAngle.field,
    },
  };
}

/**
 * The joint's frame as the form would write it: its `a` end, which the
 * joint turns about and slides along. As built, the joint origin's; null
 * before it is picked, for a rigid joint as built (it has no origin), or
 * while an offset does not bind.
 */
export function jointFrame(editor: Editor, assembly: string, form: JointForm): Json | null {
  if (form.asBuilt) {
    if (!asksOrigin(form) || !form.origin) return null;
    return builtOffset(form) && form.built ? builtFrames(editor, form.built).a : endFrame(editor, form.origin);
  }
  if (!form.second) return null;
  const bound = boundOffsets(editor, assembly, form);
  return bound.ok ? endFrame(editor, form.second, bound.offsets) : null;
}

/** The commands that add a joint from the form: two joint origins and the joint; or why the form is not ready. */
export function jointCommands(
  editor: Editor,
  assembly: string,
  form: JointForm,
): { ok: true; commands: EditorCommand[]; joint: string } | { ok: false; message: string } {
  const whole = joinsComponents(form);
  if (!form.first)
    return { ok: false, message: whole ? 'Click the first component' : 'Click where the first instance joins' };
  if (!form.second)
    return { ok: false, message: whole ? 'Click the second component' : 'Click where the second instance joins' };
  if (sameInstance(form.first, form.second)) return { ok: false, message: 'The two ends lie on the same instance' };
  if (asksOrigin(form) && !form.origin)
    return { ok: false, message: 'Click the joint origin: a face, an edge or a vertex of either component' };
  const bound = boundOffsets(editor, assembly, form);
  if (!bound.ok) return bound;
  const { offsets } = bound;
  const placed = builtOffset(form);
  if (form.asBuilt && !placed) return { ok: false, message: 'Working out where the parts stand' };
  const bind = (label: string, text: string, quantity: 'length' | 'angle') =>
    bindField(editor, assembly, label, text, quantity);
  const limits: Record<string, { min: Json; max: Json }> = {};
  for (const dof of formDofs(form)) {
    const l = form.limits[dof];
    if (!l || (l.min.trim() === '' && l.max.trim() === '')) continue;
    if (l.min.trim() === '' || l.max.trim() === '')
      return { ok: false, message: 'A limit has a lowest and a highest value' };
    const quantity = dof.startsWith('t') ? 'length' : 'angle';
    const min = bind('Limit', l.min, quantity);
    if (!min.ok) return min;
    const max = bind('Limit', l.max, quantity);
    if (!max.ok) return max;
    if (typeof min.stored === 'number' && typeof max.stored === 'number' && min.stored > max.stored)
      return { ok: false, message: "A limit's lowest value is above its highest" };
    limits[dof] = {
      min: value(editor, min.field.text, min.field.refs),
      max: value(editor, max.field.text, max.field.refs),
    };
  }
  if (form.editing)
    return editCommands(
      editor,
      assembly,
      form as JointForm & { first: JointEnd; second: JointEnd; editing: JointEditing },
      offsets,
      limits,
    );
  // The second pick is the joint's `a`: its frame is the joint's, with the offsets and angle. The first is `b`, the
  // end the values move, turned by the flip. As built, see `builtFrames`.
  const frames = form.built && placed ? builtFrames(editor, form.built) : null;
  const a = jointOriginRow(editor, frames ? frames.a : endFrame(editor, form.second, offsets));
  const b = jointOriginRow(editor, frames ? frames.b : endFrame(editor, form.first, { flip: form.flip }));
  const joint = jointRow(editor, form.kind, a.id as string, b.id as string, { limits, slide: slideOf(form) });
  const names = { ...form.first.names, ...form.second.names, ...form.origin?.names };
  return {
    ok: true,
    joint: joint.id as string,
    commands: [
      { type: 'addAssemblyRow', assembly, table: 'jointOrigins', row: a, names },
      { type: 'addAssemblyRow', assembly, table: 'jointOrigins', row: b },
      { type: 'addAssemblyRow', assembly, table: 'joints', row: joint },
    ],
  };
}

/**
 * The two ends' frames of a joint as built: with a joint origin, the end on
 * its component attached to it as it is and the other placed by the offset;
 * with none, the second component's end at its origin and the first's
 * placed by the offset.
 */
function builtFrames(editor: Editor, built: Built): { a: Json; b: Json } {
  if (!built.origin || !built.on) {
    return { a: endFrame(editor, built.second), b: endFrame(editor, built.first, { placed: built.offset }) };
  }
  const pick = endFrame(editor, built.origin);
  return built.on === 'first'
    ? { a: endFrame(editor, built.second, { placed: built.offset }), b: pick }
    : { a: pick, b: endFrame(editor, built.first, { placed: built.offset }) };
}

/** The degrees of freedom the form's joint has: its kind's, a slider's or a pin-slot's along its slide axis. */
export const formDofs = (form: Pick<JointForm, 'kind' | 'slide'>): readonly string[] =>
  jointDofs(form.kind, slideOf(form)) ?? [];

/** The slide axis a joint of `kind` takes when the row says none: a slider's z, a pin-slot's x. */
export const defaultSlide = (kind: JointKind): SlideAxis => (kind === 'pinSlot' ? 'x' : 'z');

/**
 * The slide axis the joint row is written with: a slider's or a pin-slot's,
 * when not its default (z, x), and one it can take (a pin-slot's slot runs
 * across its turn about z).
 */
const slideOf = (form: Pick<JointForm, 'kind' | 'slide'>): SlideAxis | undefined =>
  form.kind === 'slider' && form.slide !== 'z'
    ? form.slide
    : form.kind === 'pinSlot' && form.slide === 'y'
      ? 'y'
      : undefined;

/**
 * The commands that rewrite an edited joint: each joint origin whose end,
 * offsets, angle or flip changed is written again (a new origin when
 * another joint shares it), then the joint's kind, slide axis and limits.
 * A changed kind or slide axis starts its state afresh, as its degrees of
 * freedom differ.
 */
function editCommands(
  editor: Editor,
  assembly: string,
  form: JointForm & { first: JointEnd; second: JointEnd; editing: JointEditing },
  offsets: EndOffsets,
  limits: Record<string, { min: Json; max: Json }>,
): { ok: true; commands: EditorCommand[]; joint: string } {
  const { editing } = form;
  const asm = assemblyOf(editor.document, assembly);
  const row = rowsOf(asm, 'joints').find((j) => j.id === editing.joint) as Json;
  const shared = (origin: string) =>
    rowsOf(asm, 'joints').some(
      (j) =>
        j.id !== editing.joint &&
        [j.a, j.b].some((e) => isPlainObject(e) && isPlainObject(e.origin) && e.origin.id === origin),
    );
  const commands: EditorCommand[] = [];
  const slide = slideOf(form);
  const set: Json = {
    kind: form.kind,
    limits: Object.fromEntries(Object.entries(limits).map(([dof, r]) => [dof, { between: r }])),
    ...(slide ? { slide } : {}),
  };
  if (form.kind !== row.kind || slide !== row.slide) set.state = {};
  const end = (side: 'a' | 'b', changed: boolean, frame: () => Json, names: Json) => {
    if (!changed) return;
    const origin = side === 'a' ? editing.second : editing.first;
    if (shared(origin)) {
      const added = jointOriginRow(editor, frame());
      commands.push({ type: 'addAssemblyRow', assembly, table: 'jointOrigins', row: added, names });
      set[side] = { origin: { id: added.id } };
    } else commands.push({ type: 'editAssemblyRow', row: origin, set: { frame: frame() }, names });
  };
  const read = editing.read;
  const asBuilt = form.asBuilt === true;
  const offsetsChanged =
    form.offsetX !== read.offsetX ||
    form.offsetY !== read.offsetY ||
    form.offset !== read.offset ||
    form.angle !== read.angle;
  const built = asBuilt && builtOffset(form) ? form.built : undefined;
  if (built) {
    // As built, both ends are written again when anything they stand on changed; a joint kept as it reads keeps them.
    const changed =
      form.first !== read.first ||
      form.second !== read.second ||
      (form.origin ?? undefined) !== read.origin ||
      !read.asBuilt ||
      built !== read.built;
    const frames = builtFrames(editor, built);
    const names = (side: 'first' | 'second') => ({
      ...form[side].names,
      ...(built.on === side ? built.origin?.names : {}),
    });
    end('a', changed, () => frames.a, names('second'));
    end('b', changed, () => frames.b, names('first'));
  } else {
    // As when added: the second pick is `a`, with the offsets and angle; the first is `b`, with the flip.
    end(
      'a',
      form.second !== read.second || asBuilt !== read.asBuilt || offsetsChanged,
      () => endFrame(editor, form.second, offsets),
      form.second.names,
    );
    end(
      'b',
      form.first !== read.first || asBuilt !== read.asBuilt || form.flip !== read.flip,
      () => endFrame(editor, form.first, { flip: form.flip }),
      form.first.names,
    );
  }
  const unset = !slide && row.slide !== undefined ? { unset: ['slide'] } : {};
  commands.push({ type: 'editAssemblyRow', row: editing.joint, set, ...unset });
  return { ok: true, commands, joint: editing.joint };
}

/**
 * Whether the joints set an instance's placement (12.2): it is joined, its
 * body (the instance, or the rigid group it is in) is not grounded, and the
 * bodies joined with it hold a grounded one or the assembly's own geometry,
 * or start with another body (a group joined to nothing grounded stays
 * where its first instance, in table order, stands). Its stored placement
 * is then only where the solve starts.
 */
export function placedByJoints(doc: Json, assembly: string, instance: string): boolean {
  const asm = assemblyOf(doc, assembly);
  const flag = flagReader(doc);
  const rows = rowsOf(asm, 'instances').filter((r) => !flag(r.suppressed));
  const ids = rows.map((r) => r.id as string);
  if (!ids.includes(instance)) return false;
  const GROUND = '';
  const parent = new Map<string, string>([[GROUND, GROUND], ...ids.map((i): [string, string] => [i, i])]);
  const find = (i: string): string => {
    let r = i;
    while (parent.get(r) !== r) r = parent.get(r) as string;
    return r;
  };
  const join = (a: string, b: string) => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent.set(rb, ra);
  };
  // Bodies: a rigid group's members move as one.
  const body = new Map(ids.map((i): [string, string] => [i, i]));
  for (const g of rowsOf(asm, 'rigidGroups')) {
    const members = (((g.members as Json | undefined)?.set as Json[] | undefined) ?? []).flatMap((m) => {
      const id = instanceOfPath(m);
      return id && ids.includes(id) ? [id] : [];
    });
    for (const m of members.slice(1)) {
      join(members[0] as string, m);
      body.set(m, members[0] as string);
    }
  }
  const bodyOf = (i: string) => {
    let b = i;
    while (body.get(b) !== b) b = body.get(b) as string;
    return b;
  };
  const grounded = new Set(rows.filter((r) => flag(r.grounded)).map((r) => bodyOf(r.id as string)));
  let joined = false;
  for (const j of rowsOf(asm, 'joints')) {
    if (flag(j.suppressed)) continue;
    const a = endInstance(doc, assembly, j.a, ids) ?? GROUND;
    const b = endInstance(doc, assembly, j.b, ids) ?? GROUND;
    if (a === b) continue;
    if ([a, b].some((e) => e !== GROUND && bodyOf(e) === bodyOf(instance))) joined = true;
    join(a, b);
  }
  const mine = bodyOf(instance);
  if (!joined || grounded.has(mine)) return false;
  const group = find(instance);
  if (find(GROUND) === group || [...grounded].some((g) => find(g) === group)) return true;
  // Grounded by nothing: the group's first body stays where it is stored.
  const first = ids.find((i) => find(i) === group);
  return first === undefined || bodyOf(first) !== mine;
}

/** The joints an instance moves in: each with the end it stands on. */
export function jointsOf(doc: Json, assembly: string, instance: string): { joint: Json; side: 'a' | 'b' }[] {
  const row = assemblyOf(doc, assembly);
  const instances = rowsOf(row, 'instances').map((r) => r.id as string);
  return rowsOf(row, 'joints').flatMap((j): { joint: Json; side: 'a' | 'b' }[] => {
    const a = endInstance(doc, assembly, j.a, instances);
    const b = endInstance(doc, assembly, j.b, instances);
    return b === instance
      ? [{ joint: j, side: 'b' as const }]
      : a === instance
        ? [{ joint: j, side: 'a' as const }]
        : [];
  });
}
