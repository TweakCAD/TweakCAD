/**
 * What `core.fillet` and `core.chamfer` share: target sets resolved to the
 * edges they stand for, one kernel call per live shape, and the naming of
 * blends and corners (9.4).
 */
import { OcctError, type EvolutionData, type ShapeHandle } from 'occt-wasm';
import {
  finest,
  resolve,
  startFeature,
  type EntityRecord,
  type BodyOutcome,
  type BuilderReport,
  type NamedEntity,
  type OperationHistory,
  type ShapeKey,
  type ShapeRef,
  type ShapeTopology,
} from '@tweakcad/format';
import { FLAG, FeaturePause, dot, norm, sub, unit, type BuildContext, type Json, type V3 } from './context';
import { membersOrSelf } from './references';
import { tangentChain } from './service/tangentChain';

/** Outward normals closer than this along an edge, in radians, make it smooth. */
const SMOOTH = 1e-4;

/** One target edge, with the size its set gives it. */
export interface TargetEdge<S> {
  edge: ShapeKey;
  size: S;
  /** The faces of its set that stand for this edge. */
  through: readonly ShapeKey[];
  /** Whether its set's blend carries on along the edge's tangent chain (the set's `chain`). */
  chain: boolean;
}

/** A set's `chain` flag; absent, the blend carries on along its edges' tangent chains. */
export function chainOf(ctx: BuildContext, set: Json): boolean {
  return set.chain === undefined || ctx.ev.values.literal(set.chain, FLAG) !== false;
}

/** The entities one target names (a selection opened into its members), and the kinds of those that are gone. */
function targetEntities(ctx: BuildContext, ref: Json): { entities: NamedEntity[]; gone: string[] } {
  if ('inContext' in ref) throw new FeaturePause('a target lies in another part');
  const { part, ev } = ctx;
  const entities: NamedEntity[] = [];
  const gone: string[] = [];
  for (const member of membersOrSelf(ctx, ref)) {
    const record = member.entity as EntityRecord | undefined;
    if (!record) throw new FeaturePause('only entity references are built yet as a target');
    const found = resolve(record, part.state, ev.adapter);
    if (found.outcome === 'ask') throw new FeaturePause('a target is ambiguous');
    if (found.outcome === 'gone') {
      const level = record.id.length > 0 ? (ev.names.get(finest(record.id)) as Json | undefined) : undefined;
      gone.push(typeof level?.kind === 'string' ? level.kind : 'target');
    } else entities.push(...found.entities);
  }
  return { entities, gone };
}

/** The edges a blend's target sets stand for, by live shape, and what of the targets is gone. */
export interface BlendTargets<S> {
  groups: Map<ShapeRef, TargetEdge<S>[]>;
  /** How many targets are gone, of how many, as a warning names them ("4 of its 16 edges are gone"); null with none gone. */
  gone: string | null;
}

/** What a warning calls the targets: their kind when they share one, else targets. */
function targetsNoun(kinds: readonly string[]): string {
  const [first] = kinds;
  return first !== undefined && (first === 'edge' || first === 'face') && kinds.every((k) => k === first)
    ? `${first}s`
    : 'targets';
}

/** Whether an edge's two faces meet without a crease at its sample point, leaving nothing to blend. */
function isSmooth(ctx: BuildContext, edge: ShapeTopology['edges'][number]): boolean {
  const { kernel: k, adapter } = ctx.ev;
  const point = adapter.samplePoint(edge.edge);
  if (!point || edge.faces.length !== 2) return false;
  const normalOn = (face: ShapeKey): V3 => {
    const handle = adapter.handleOf(face);
    const { u, v } = k.uvFromPoint(handle, { x: point[0], y: point[1], z: point[2] });
    const n = k.surfaceNormal(handle, u, v);
    return unit([n.x, n.y, n.z]);
  };
  try {
    const [a, b] = edge.faces.map((f) => normalOn(f.face)) as [V3, V3];
    return norm(sub(a, b)) < SMOOTH;
  } catch (e) {
    // No normal here: the kernel decides when it gets the edge.
    if (e instanceof OcctError) return false;
    throw e;
  }
}

/**
 * The target edges of every set, grouped by the live shape holding them and
 * in name order, so a rebuild makes the same call whatever order the kernel
 * lists edges in. A face stands for its creased edges: seams and edges smooth
 * with the next face have nothing to blend. An edge in two sets has no one
 * size, so the feature pauses. A target that is gone is left out and named
 * in `gone`, so the feature builds on the rest and warns; with every target
 * gone it pauses, and an ambiguous one pauses (9.6).
 */
export function targetEdges<S>(
  ctx: BuildContext,
  sets: readonly { targets: Json; size: S; chain: boolean }[],
): BlendTargets<S> {
  const { part, ev } = ctx;
  const claimed = new Map<ShapeKey, { set: number; target: TargetEdge<S>; body: ShapeRef }>();
  const kinds: string[] = [];
  const goneKinds: string[] = [];
  sets.forEach(({ targets, size, chain }, set) => {
    const claim = (edge: ShapeKey, body: ShapeRef, face?: ShapeKey) => {
      const held = claimed.get(edge);
      if (held && held.set !== set) throw new FeaturePause('an edge is in two sets');
      const target = held?.target ?? { edge, size, through: [], chain };
      claimed.set(edge, {
        set,
        body,
        target: face === undefined ? target : { ...target, through: [...target.through, face] },
      });
    };
    for (const ref of targets.set as Json[]) {
      const { entities, gone } = targetEntities(ctx, ref);
      goneKinds.push(...gone);
      kinds.push(...gone, ...entities.map((e) => e.kind));
      for (const e of entities) {
        if (e.kind === 'edge') claim(e.key, e.body);
        else if (e.kind === 'face') {
          for (const edge of ev.adapter.topology(e.body).edges) {
            if (edge.form === 'normal' && edge.faces.some((f) => f.face === e.key) && !isSmooth(ctx, edge))
              claim(edge.edge, e.body, e.key);
          }
        } else throw new FeaturePause('a target is neither an edge nor a face');
      }
    }
  });

  const nameOf = (edge: ShapeKey) => finest((part.state.get(edge) as NamedEntity).ladder);
  const groups = new Map<ShapeRef, TargetEdge<S>[]>();
  const ordered = [...claimed.values()].sort((x, y) => {
    const [a, b] = [nameOf(x.target.edge), nameOf(y.target.edge)];
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const { target, body } of ordered) {
    if (!part.shapes.has(body)) throw new FeaturePause('a target is on a body with no shape');
    groups.set(body, [...(groups.get(body) ?? []), target]);
  }
  if (goneKinds.length === 0) return { groups, gone: null };
  const noun = targetsNoun(kinds);
  if (goneKinds.length === kinds.length)
    throw new FeaturePause(
      kinds.length === 1 ? `its ${noun.slice(0, -1)} is gone` : `all ${kinds.length} of its ${noun} are gone`,
    );
  const verb = goneKinds.length === 1 ? 'is' : 'are';
  return { groups, gone: `${goneKinds.length} of its ${kinds.length} ${noun} ${verb} gone` };
}

/**
 * The face each target edge of a chamfer takes its first distance on. The
 * kernel chamfers a contour of tangent edges from one side all along it, so
 * a contour takes one side: its first target edge in name order sets it
 * (`referenceFace`), and every edge reached from that one along its tangent
 * chain, listed or not, takes the face that carries the side on: a face it
 * shares with the edge it is reached from, or else, round a crease-free
 * turn, the face whose normal at their common vertex lies nearer that
 * edge's face's.
 */
export function chamferFaces<S>(
  ctx: BuildContext,
  shape: ShapeRef,
  edges: readonly TargetEdge<S>[],
): Map<ShapeKey, ShapeKey> {
  const { kernel: k, adapter } = ctx.ev;
  const facesOf = new Map(adapter.topology(shape).edges.map((e) => [e.edge, [...new Set(e.faces.map((f) => f.face))]]));
  const normalAt = (face: ShapeKey, vertex: ShapeKey): V3 | null => {
    const point = adapter.measures(vertex).point;
    if (!point) return null;
    try {
      const handle = adapter.handleOf(face);
      const { u, v } = k.uvFromPoint(handle, { x: point[0], y: point[1], z: point[2] });
      const n = k.surfaceNormal(handle, u, v);
      return unit([n.x, n.y, n.z]);
    } catch (e) {
      if (e instanceof OcctError) return null;
      throw e;
    }
  };
  const side = new Map<ShapeKey, ShapeKey>();
  for (const target of edges) {
    if (side.has(target.edge)) continue;
    side.set(target.edge, referenceFace(ctx, shape, target));
    tangentChain(k, adapter, shape, target.edge, (from, to, vertex) => {
      const own = side.get(from);
      const theirs = facesOf.get(to) ?? [];
      if (own === undefined || theirs.length !== 2) return;
      const other = (facesOf.get(from) ?? []).find((f) => f !== own);
      if (theirs.includes(own)) side.set(to, own);
      else if (other !== undefined && theirs.includes(other)) side.set(to, theirs.find((f) => f !== other) as ShapeKey);
      else {
        const n = normalAt(own, vertex);
        const [a, b] = theirs.map((f) => normalAt(f, vertex));
        if (!n || !a || !b) return;
        side.set(to, (Math.abs(dot(n, a)) >= Math.abs(dot(n, b)) ? theirs[0] : theirs[1]) as ShapeKey);
      }
    });
  }
  return side;
}

/**
 * The face of an edge's two that takes a chamfer's first distance when the
 * edge starts its contour: a target face of its set if just one of the two
 * is one, otherwise the one with the lower name. Names, unlike the kernel's
 * face order, hold across rebuilds.
 */
export function referenceFace<S>(ctx: BuildContext, shape: ShapeRef, target: TargetEdge<S>): ShapeKey {
  const { part, ev } = ctx;
  const faces =
    ev.adapter
      .topology(shape)
      .edges.find((e) => e.edge === target.edge)
      ?.faces.map((f) => f.face) ?? [];
  const [a, b] = faces;
  if (faces.length !== 2 || a === undefined || b === undefined)
    throw new FeaturePause('a chamfer edge does not lie between two faces');
  const through = faces.filter((f) => target.through.includes(f));
  if (through.length === 1) return through[0] as ShapeKey;
  const [nameA, nameB] = [a, b].map((f) => finest((part.state.get(f) as NamedEntity).ladder)) as [string, string];
  if (nameA === nameB)
    throw new FeaturePause('the two faces of a chamfer edge share a name, so neither can take the first distance');
  return nameA < nameB ? a : b;
}

/** Input faces of each result face, kept or modified. */
function sourcesOf(history: OperationHistory): Map<ShapeKey, ShapeKey[]> {
  const sources = new Map<ShapeKey, ShapeKey[]>();
  for (const f of history.faces.kept) sources.set(f, [f]);
  for (const [from, to] of history.faces.modified)
    for (const t of to) sources.set(t, [...(sources.get(t) ?? []), from]);
  return sources;
}

/** The input vertex a face with no history rounds off, when its neighbours say so exactly. */
function cornerVertex(
  face: ShapeKey,
  result: ShapeTopology,
  input: ShapeTopology,
  blendEdge: ReadonlyMap<ShapeKey, ShapeKey>,
  sources: ReadonlyMap<ShapeKey, readonly ShapeKey[]>,
): ShapeKey | undefined {
  const near = new Set(
    result.edges.filter((e) => e.faces.some((f) => f.face === face)).flatMap((e) => e.faces.map((f) => f.face)),
  );
  near.delete(face);
  const ends = (edge: ShapeKey) => input.edges.find((e) => e.edge === edge)?.ends ?? [];
  const [first, ...rest] = [...near].flatMap((f) => blendEdge.get(f) ?? []);
  if (first === undefined) return undefined;
  let shared = ends(first).filter((v) => rest.every((edge) => ends(edge).includes(v)));
  if (shared.length > 1) {
    // Blends of edges with both ends in common: the corner's plain neighbours tell the end.
    const plain = [...near].filter((f) => !blendEdge.has(f)).flatMap((f) => sources.get(f) ?? []);
    shared = shared.filter((v) => {
      const around = input.vertices.find((x) => x.vertex === v)?.faces ?? [];
      return plain.every((f) => around.includes(f));
    });
  }
  return shared.length === 1 ? shared[0] : undefined;
}

/**
 * The pause of a fillet or chamfer the kernel could not build. Where an edge
 * it blames ends where bodies touch along a line, that is the reason, naming
 * every target edge ending there; otherwise the target edges on the contours
 * it names, in plain words. It blames all of them when it names none.
 */
function refusal<S>(
  ctx: BuildContext,
  label: 'fillet' | 'chamfer',
  shape: ShapeRef,
  edges: readonly TargetEdge<S>[],
  error: OcctError,
): FeaturePause {
  const size = label === 'fillet' ? 'radius' : 'size';
  const faulty = new Set<number>(error.faultyEdges ?? []);
  const failed = edges.filter((e) => faulty.has(ctx.ev.adapter.handleOf(e.edge) as number)).map((e) => e.edge);
  const touching = endsWhereBodiesTouch(ctx, shape, edges);
  const blamed = failed.length > 0 ? failed : edges.map((e) => e.edge);
  if (blamed.some((e) => touching.includes(e))) return touchPause(label, touching);
  if (failed.length === 0) return new FeaturePause(`the ${label} cannot be built on these edges`);
  const one = failed.length === 1;
  return new FeaturePause(
    `the ${label} does not fit along ${failed.length} of its edges: try a smaller ${size} or leave ${one ? 'it' : 'them'} out`,
    failed,
  );
}

/**
 * The target edges with an end where bodies touch along a line: an edge there
 * lies on more than two faces. The kernel's blends need two faces on every
 * edge they meet at a contour's ends, and refuse there.
 */
function endsWhereBodiesTouch<S>(ctx: BuildContext, shape: ShapeRef, edges: readonly TargetEdge<S>[]): ShapeKey[] {
  const topology = ctx.ev.adapter.topology(shape);
  const touching = new Set(
    topology.edges.filter((e) => new Set(e.faces.map((f) => f.face)).size > 2).flatMap((e) => e.ends),
  );
  if (touching.size === 0) return [];
  const ends = new Map(topology.edges.map((e) => [e.edge, e.ends]));
  return edges.filter((t) => (ends.get(t.edge) ?? []).some((v) => touching.has(v))).map((t) => t.edge);
}

/** The pause of target edges that end where bodies touch along a line. */
function touchPause(label: 'fillet' | 'chamfer', edges: readonly ShapeKey[]): FeaturePause {
  const one = edges.length === 1;
  return new FeaturePause(
    `the ${label} cannot be built where bodies touch along a line: ${edges.length} of its edges ${one ? 'ends' : 'end'} there; leave ${one ? 'it' : 'them'} out or let the bodies overlap`,
    edges,
  );
}

/**
 * The edges a blend ran along past target edges whose set has `chain` false:
 * edges the kernel blended that are no target, reached from such a target
 * through the ends of other edges so blended. The kernel carries a blend on
 * along every edge tangent to a given one.
 */
function pastTargets<S>(
  ctx: BuildContext,
  shape: ShapeRef,
  edges: readonly TargetEdge<S>[],
  history: OperationHistory,
): ShapeKey[] {
  if (edges.every((e) => e.chain)) return [];
  const targets = new Set(edges.map((e) => e.edge));
  const extra = new Set([...history.facesFromEdge.keys()].filter((e) => !targets.has(e)));
  if (extra.size === 0) return [];
  const ends = new Map(ctx.ev.adapter.topology(shape).edges.map((e) => [e.edge, e.ends]));
  const reached = new Set<ShapeKey>();
  const queue = edges.filter((e) => !e.chain).map((e) => e.edge);
  while (queue.length > 0) {
    const at = new Set(ends.get(queue.pop() as ShapeKey) ?? []);
    for (const e of extra) {
      if (reached.has(e) || !(ends.get(e) ?? []).some((v) => at.has(v))) continue;
      reached.add(e);
      queue.push(e);
    }
  }
  return [...reached];
}

/** Blends and chamfer faces under `role` from their edges, corners from the input vertex (9.4). */
function outputsOf(
  ctx: BuildContext,
  history: OperationHistory,
  shape: ShapeRef,
  role: string,
): BuilderReport['outputs'] {
  const { adapter } = ctx.ev;
  const outputs: { entity: ShapeKey; role: string; src: { entity: ShapeKey }[] }[] = [];
  const blendEdge = new Map<ShapeKey, ShapeKey>();
  for (const [edge, faces] of history.facesFromEdge) {
    for (const face of faces) {
      if (blendEdge.has(face)) throw new FeaturePause('one blend face came from two edges');
      blendEdge.set(face, edge);
      outputs.push({ entity: face, role, src: [{ entity: edge }] });
    }
  }
  const sources = sourcesOf(history);
  const result = adapter.topology(history.result);
  const input = adapter.topology(shape);
  for (const face of history.faces.added) {
    const vertex = cornerVertex(face, result, input, blendEdge, sources);
    if (vertex !== undefined) outputs.push({ entity: face, role: 'corner', src: [{ entity: vertex }] });
  }
  return outputs;
}

/** Each solid of the result is the input solid its surviving faces came from. */
function outcomesOf(ctx: BuildContext, history: OperationHistory, shape: ShapeRef): BodyOutcome[] {
  const { adapter } = ctx.ev;
  const solidOf = new Map<ShapeKey, ShapeKey>();
  for (const s of adapter.topology(shape).solids) for (const f of s.faces) solidOf.set(f, s.solid);
  const sources = sourcesOf(history);
  return adapter.topology(history.result).solids.map((solid) => {
    const inputs = new Set(solid.faces.flatMap((f) => sources.get(f) ?? []).flatMap((f) => solidOf.get(f) ?? []));
    const [same] = inputs;
    if (inputs.size !== 1 || same === undefined)
      throw new FeaturePause('a solid of the result does not come from one body');
    return { solid: solid.solid, from: { same } };
  });
}

/**
 * Runs `make` once for each live shape holding targets, names each result,
 * and replaces the shapes. A kernel refusal or an invalid result pauses the
 * feature, leaving the part as it was.
 */
export function buildBlends<S>(
  ctx: BuildContext,
  role: 'blend' | 'chamfer',
  groups: ReadonlyMap<ShapeRef, readonly TargetEdge<S>[]>,
  make: (handle: ShapeHandle, shape: ShapeRef, edges: readonly TargetEdge<S>[]) => EvolutionData,
): void {
  const { id, ordinal, part } = ctx;
  const { kernel: k, adapter, names } = ctx.ev;
  const label = role === 'blend' ? 'fillet' : 'chamfer';
  const namer = startFeature(part.state, { feature: id, ordinal }, adapter, names);
  const outcomes: BodyOutcome[] = [];
  const replaced: { from: ShapeRef; to: ShapeRef; handle: ShapeHandle }[] = [];
  for (const [shape, edges] of groups) {
    const handle = part.shapes.get(shape) as ShapeHandle;
    let evolution: EvolutionData;
    try {
      evolution = make(handle, shape, edges);
    } catch (e) {
      if (e instanceof OcctError) throw refusal(ctx, label, shape, edges, e);
      throw e;
    }
    if (!k.isValid(evolution.result)) throw new FeaturePause(`the kernel built an invalid shape for this ${label}`);
    const history = adapter.history(evolution, [{ shape, use: 'target' }]);
    const past = pastTargets(ctx, shape, edges, history);
    if (past.length > 0) {
      const one = past.length === 1;
      throw new FeaturePause(
        `the ${label} cannot stop where its edges meet ${one ? 'a tangent edge' : `${past.length} tangent edges`}: add ${one ? 'it' : 'them'} to the ${label}, or turn Tangent chain on`,
        past,
      );
    }
    namer.step(history, { outputs: outputsOf(ctx, history, shape, role), dividers: [] });
    outcomes.push(...outcomesOf(ctx, history, shape));
    replaced.push({ from: shape, to: history.result, handle: evolution.result });
  }
  part.state = namer.finish(outcomes);
  for (const r of replaced) {
    part.shapes.delete(r.from);
    part.shapes.set(r.to, r.handle);
  }
}
