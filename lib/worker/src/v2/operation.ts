/**
 * A feature's operation (7.3): its tool bodies become new bodies, or join,
 * cut or intersect target bodies, each kernel boolean one named step.
 */
import { BooleanOp, type EvolutionData, type OcctKernel, type ShapeHandle } from 'occt-wasm';
import {
  type BodyOutcome,
  type CopyStep,
  type FeatureNamer,
  type OperationHistory,
  type ShapeKey,
  type ShapeRef,
  type SrcFact,
} from '@tweakcad/format';
import { HASH_BOUND } from '@tweakcad/kernel/src/namingAdapter.ts';
import { FLAG, FeaturePause, TEXT, type BuildContext, type Json } from './context';
import { entitiesOf, membersOrSelf } from './references';

/** One tool body a feature built, already named by the feature's namer. */
export interface Tool {
  shape: ShapeRef;
  handle: ShapeHandle;
  /** The `src` of a new body that holds this tool. */
  src: readonly SrcFact[];
}

export interface Live {
  shape: ShapeRef;
  handle: ShapeHandle;
}

/** The kernel's signed volume of `handle`, measured once while the evaluation's adapter lives (`NamingAdapter.volume`). */
export function volumeOf(ctx: BuildContext, handle: ShapeHandle): number {
  return ctx.ev.adapter.volume(handle);
}

/** Gives each solid of `shape` a shape of its own, so one can be used without the others. */
export function divide(ctx: BuildContext, namer: FeatureNamer, shape: ShapeRef): Map<ShapeKey, Live> {
  const { part, ev } = ctx;
  const live = new Map<ShapeKey, Live>();
  for (const { solid } of ev.adapter.topology(shape).solids) {
    const handle = ev.adapter.handleOf(solid);
    live.set(solid, { shape: ev.adapter.addShape(handle, `solid:${ctx.id}:${solid}`), handle });
  }
  namer.regroup([...live.values()].map((l) => l.shape));
  part.shapes.delete(shape);
  for (const l of live.values()) part.shapes.set(l.shape, l.handle);
  return live;
}

/** The live bodies `refs` name, each as a shape of its own; a body named twice comes once. `what` names them in pauses. */
export function liveBodies(
  ctx: BuildContext,
  namer: FeatureNamer,
  refs: readonly Json[],
  what = 'a target body',
): Live[] {
  const { part, ev } = ctx;
  const out = new Map<ShapeRef, Live>();
  const divided = new Map<ShapeKey, Live>();
  for (const ref of refs.flatMap((r) => membersOrSelf(ctx, r))) {
    // A body of another part is geometry to read, never a body this part can change.
    if ('inContext' in ref) throw new FeaturePause(`${what} lies in another part`);
    for (const e of entitiesOf(ctx, ref, what)) {
      const shape = part.state.bodies.get(e.key);
      if (shape === undefined) throw new FeaturePause(`${what} is not a live body`);
      if (!divided.has(e.key) && ev.adapter.topology(shape).solids.length > 1) {
        for (const [solid, live] of divide(ctx, namer, shape)) divided.set(solid, live);
      }
      const handle = part.shapes.get(shape);
      const live = divided.get(e.key) ?? (handle && { shape, handle });
      if (!live) throw new FeaturePause(`${what} has no shape`);
      out.set(live.shape, live);
    }
  }
  return [...out.values()];
}

/**
 * The target bodies of an operation, as live shapes, one body each: the
 * bodies picked, or every live body but those `all.except` names. A body
 * left out that is gone or ambiguous pauses, as a picked one does.
 */
export function targetsOf(ctx: BuildContext, namer: FeatureNamer, targets: Json): Live[] {
  const { part, ev } = ctx;
  if ('bodies' in targets) return liveBodies(ctx, namer, (targets.bodies as Json).set as Json[]);
  const except = ((targets.all as Json | undefined)?.except as Json | undefined)?.set as Json[] | undefined;
  const left = new Set<ShapeKey>();
  for (const ref of (except ?? []).flatMap((r) => membersOrSelf(ctx, r))) {
    if ('inContext' in ref) throw new FeaturePause('a body left out lies in another part');
    for (const e of entitiesOf(ctx, ref, 'a body left out')) left.add(e.key);
  }
  return [...part.shapes].flatMap(([shape, handle]) => {
    const solids = ev.adapter.topology(shape).solids;
    if (solids.length > 1)
      return [...divide(ctx, namer, shape)].filter(([solid]) => !left.has(solid)).map(([, live]) => live);
    return solids.some((s) => left.has(s.solid)) ? [] : [{ shape, handle }];
  });
}

/** A new shape's history: every face and edge is added. */
export function madeHistory(ctx: BuildContext, shape: ShapeRef): OperationHistory {
  const t = ctx.ev.adapter.topology(shape);
  const none = { kept: [], modified: new Map(), deleted: [] };
  return {
    result: shape,
    inputs: [],
    faces: { ...none, added: t.faces },
    edges: { ...none, added: t.edges.map((e) => e.edge) },
    facesFromFace: new Map(),
    facesFromEdge: new Map(),
  };
}

/** The step a kept tool's copy carries (9.5): the copy the operation of `feature` uses up, the tool itself staying. */
export const keptToolStep = (feature: string): CopyStep => ({ op: { id: feature }, key: { tool: {} } });

/**
 * A copy of `source` where it lies, named with `step`, so an operation can use
 * the copy up while the source stays with its names. A zero translation in
 * the kernel copies every sub-shape, so the copy shares no key with its source.
 */
export function copyInPlace(ctx: BuildContext, namer: FeatureNamer, source: Live, step: CopyStep): Live {
  const { kernel: k, adapter } = ctx.ev;
  const evolution = k.translateWithHistory(source.handle, 0, 0, 0, adapter.faceHashes([source.shape]), HASH_BOUND);
  const history = adapter.history(evolution, [{ shape: source.shape, use: 'target' }]);
  const own = new Set(adapter.topology(source.shape).faces);
  if (adapter.topology(history.result).faces.some((f) => own.has(f)))
    throw new FeaturePause('the kernel shared faces between a tool and its copy');
  namer.copy(history, step);
  return { shape: history.result, handle: evolution.result };
}

/** Two bodies closer than this (mm) meet. */
export const CONTACT = 1e-7;

/**
 * Whether two shapes meet: closer than `CONTACT`, or one inside the other.
 * Loose boxes always hold the shape, so boxes further apart than that settle
 * it without measuring the distance, which costs far more on shapes with many
 * faces.
 */
export function meets(ctx: BuildContext, a: ShapeHandle, b: ShapeHandle): boolean {
  const k = ctx.ev.kernel;
  if (boxesApart(ctx, a, b)) return false;
  if (k.distanceBetween(a, b) <= CONTACT) return true;
  return holdsSolidOf(k, b, a) || holdsSolidOf(k, a, b);
}

/** Whether the loose boxes of two shapes lie further than `CONTACT` apart, so the shapes cannot meet. */
function boxesApart(ctx: BuildContext, a: ShapeHandle, b: ShapeHandle): boolean {
  const k = ctx.ev.kernel;
  const p = k.getBoundingBox(a, { precise: false });
  const q = k.getBoundingBox(b, { precise: false });
  return (
    p.xmin > q.xmax + CONTACT ||
    q.xmin > p.xmax + CONTACT ||
    p.ymin > q.ymax + CONTACT ||
    q.ymin > p.ymax + CONTACT ||
    p.zmin > q.zmax + CONTACT ||
    q.zmin > p.zmax + CONTACT
  );
}

/**
 * Whether a solid of `outer` holds a solid of `inner`, for shapes whose
 * boundaries are apart: each solid of `inner` then lies wholly inside or
 * wholly outside each solid of `outer`, so one vertex of it tells.
 */
function holdsSolidOf(k: OcctKernel, outer: ShapeHandle, inner: ShapeHandle): boolean {
  const holders = k.getSubShapes(outer, 'solid');
  const held = k.getSubShapes(inner, 'solid');
  try {
    return held.some((solid) => {
      const vertices = k.getSubShapes(solid, 'vertex');
      try {
        const first = vertices[0];
        return first !== undefined && holders.some((holder) => k.containsPoint(holder, k.vertexPosition(first)));
      } finally {
        for (const v of vertices) k.release(v);
      }
    });
  } finally {
    for (const s of [...holders, ...held]) k.release(s);
  }
}

/** A body whose volume changed by less than this fraction kept its volume through a cut or intersect. */
const SAME_VOLUME = 1e-9;

/** Coplanar and coaxial faces a join leaves level with each other merge within this angle (radians). */
export const REFINE_ANGLE = 1e-6;

/** A fuse's kernel result, and the check that it lost no body, run on its history once that is read. */
interface Fused {
  evolution: EvolutionData;
  check(history: OperationHistory): void;
}

/**
 * One kernel boolean of `args` with `tools`, merging the faces it leaves
 * level with each other (`REFINE_ANGLE`), with face history for every input.
 * Where the merge leaves an invalid solid (as it can over a sphere's seam or
 * poles), the boolean runs again without it, and `valid` tells whether that
 * one is valid.
 */
function refinedBoolean(
  ctx: BuildContext,
  op: BooleanOp,
  args: readonly Live[],
  tools: readonly Live[],
): { evolution: EvolutionData; valid: boolean } {
  const { kernel: k, adapter } = ctx.ev;
  const run = (refine: boolean) =>
    k.booleanOp(
      op,
      args.map((t) => t.handle),
      tools.map((t) => t.handle),
      {
        ...(refine ? { simplifyAngularTolerance: REFINE_ANGLE } : {}),
        inputFaceHashes: adapter.faceHashes([...args, ...tools].map((b) => b.shape)),
        hashUpperBound: HASH_BOUND,
      },
    );
  const refined = run(true);
  if (k.isValid(refined.result)) return { evolution: refined, valid: true };
  const plain = run(false);
  if (!k.isValid(plain.result)) {
    k.release(plain.result);
    return { evolution: refined, valid: false };
  }
  k.release(refined.result);
  return { evolution: plain, valid: true };
}

/**
 * `tools` fused onto `targets` in one kernel boolean, merging the faces it
 * leaves level with each other. Where the merge leaves an invalid solid (as it
 * can joining spheres over their seam or poles), the fuse runs again without
 * it. A union is never smaller than the largest body in it, so a smaller
 * result has lost one, and pauses. A body the kernel drops has no face of its
 * own in the result (`ownFaces`), so the volumes are measured only where a
 * body has none (lost, or swallowed whole by another), or the result is not a
 * valid solid: a union's volume on freeform faces can take seconds.
 */
function refinedFuse(ctx: BuildContext, targets: readonly Live[], tools: readonly Live[]): Fused {
  const { adapter } = ctx.ev;
  const volume = (h: ShapeHandle): number => Math.abs(volumeOf(ctx, h));
  const bodies = [...targets, ...tools];
  const { evolution, valid } = refinedBoolean(ctx, BooleanOp.Fuse, targets, tools);
  const result = evolution.result;
  return {
    evolution,
    check(history) {
      const owning = ownFaces(
        history,
        bodies.map((b) => adapter.topology(b.shape).faces),
      );
      if (valid && owning.every(Boolean)) return;
      const largest = Math.max(...bodies.map((b) => volume(b.handle)));
      if (volume(result) < 0.99 * largest) throw new FeaturePause('the kernel lost a body joining these');
    },
  };
}

/**
 * For each input, whether a face of the result is its own: one of its faces
 * kept, or one its faces became that no other input's face became too. A face
 * a body shares with another (level faces merged, or a face lying on
 * another's) does not tell that the body is there.
 */
function ownFaces(history: OperationHistory, inputs: readonly (readonly ShapeKey[])[]): boolean[] {
  const kept = new Set(history.faces.kept);
  const owner = new Map<ShapeKey, number>();
  inputs.forEach((faces, i) => {
    for (const face of faces) {
      for (const image of kept.has(face) ? [face] : (history.faces.modified.get(face) ?? [])) {
        const was = owner.get(image);
        if (was === undefined) owner.set(image, i);
        else if (was !== i) owner.set(image, -1);
      }
    }
  });
  const owning = new Set(owner.values());
  return inputs.map((_, i) => owning.has(i));
}

/**
 * One kernel boolean of `a` with `b`, named as a step. A join merges the
 * faces it leaves level with each other (`refinedFuse`), and so does a cut or
 * intersect with `seated` where a face of `b` lies on a face of `a`
 * (`seatedCut`); a cut or intersect by a tool divides by the faces of its
 * lumps that meet `a` (`dividersOf`), or by
 * `dividers` of them where a tool has so many that telling each piece from
 * all of them is the cost of the feature.
 */
export function namedBoolean(
  ctx: BuildContext,
  namer: FeatureNamer,
  kind: 'fuse' | 'cut' | 'intersect',
  a: Live,
  b: Live,
  use: 'tool' | 'target',
  dividers?: readonly ShapeKey[],
  seated = false,
): { live: Live; history: OperationHistory } {
  if (kind !== 'fuse') {
    if (!seated) return namedStep(ctx, namer, kind, a, b, use, cutEvolution(ctx, kind, a, b), { dividers });
    const { evolution, history } = seatedCut(ctx, kind, a, b, use);
    return namedStep(ctx, namer, kind, a, b, use, evolution, { dividers, history });
  }
  const fused = refinedFuse(ctx, [a], [b]);
  return namedStep(ctx, namer, kind, a, b, use, fused.evolution, { dividers, check: fused.check });
}

/** The kernel cut or intersect of `a` by `b`, not named yet. */
function cutEvolution(ctx: BuildContext, kind: 'cut' | 'intersect', a: Live, b: Live): EvolutionData {
  const { kernel: k, adapter } = ctx.ev;
  const hashes = adapter.faceHashes([a.shape, b.shape]);
  return kind === 'cut'
    ? k.cutWithHistory(a.handle, b.handle, hashes, HASH_BOUND)
    : k.intersectWithHistory(a.handle, b.handle, hashes, HASH_BOUND);
}

/**
 * The kernel cut or intersect of `a` by `b` and its history. Where a face of
 * `b` lies on a face of `a` (a bolt head seated on the face it cuts), the
 * kernel leaves that face of `a` in pieces along the outline of the one on
 * it; the boolean then runs again merging the faces it leaves level with each
 * other (`refinedBoolean`), so the face stays one face, as a join leaves it.
 * Other cuts keep the kernel's faces: merging every cut's faces can leave
 * shapes that later booleans take far longer over.
 */
function seatedCut(
  ctx: BuildContext,
  kind: 'cut' | 'intersect',
  a: Live,
  b: Live,
  use: 'tool' | 'target',
): { evolution: EvolutionData; history: OperationHistory } {
  const evolution = cutEvolution(ctx, kind, a, b);
  const history = stepHistory(ctx, a, b, use, evolution);
  if (!liesOn(ctx, history, a, b)) return { evolution, history };
  ctx.ev.kernel.release(evolution.result);
  const refined = refinedBoolean(ctx, kind === 'cut' ? BooleanOp.Cut : BooleanOp.Common, [a], [b]).evolution;
  return { evolution: refined, history: stepHistory(ctx, a, b, use, refined) };
}

/** Whether a face of `b` lies on a face of `a` in `history`: the boolean made one face of both. */
function liesOn(ctx: BuildContext, history: OperationHistory, a: Live, b: Live): boolean {
  const { adapter } = ctx.ev;
  const images = (shape: ShapeRef) => adapter.topology(shape).faces.flatMap((f) => history.faces.modified.get(f) ?? []);
  const ofA = new Set(images(a.shape));
  return images(b.shape).some((f) => ofA.has(f));
}

/** The history of `evolution`, a kernel boolean of `a` with `b`, its result registered with the adapter. */
function stepHistory(ctx: BuildContext, a: Live, b: Live, use: 'tool' | 'target', evolution: EvolutionData) {
  return ctx.ev.adapter.history(evolution, [
    { shape: a.shape, use: 'target' },
    { shape: b.shape, use },
  ]);
}

/** `evolution`, a kernel boolean of `a` with `b`, named as a step, as `namedBoolean` names it. */
function namedStep(
  ctx: BuildContext,
  namer: FeatureNamer,
  kind: 'fuse' | 'cut' | 'intersect',
  a: Live,
  b: Live,
  use: 'tool' | 'target',
  evolution: EvolutionData,
  given: {
    dividers?: readonly ShapeKey[] | undefined;
    /** Run on the history once it is read, before the step is named. */
    check?: Fused['check'];
    /** The history, where it was read already (`stepHistory`). */
    history?: OperationHistory;
  } = {},
): { live: Live; history: OperationHistory } {
  const { dividers, check } = given;
  const history = given.history ?? stepHistory(ctx, a, b, use, evolution);
  check?.(history);
  namer.step(
    history,
    {
      outputs: [],
      dividers: use === 'tool' && kind !== 'fuse' ? (dividers ?? (() => dividersOf(ctx, a, b, history))) : [],
    },
    'normal',
  );
  return { live: { shape: history.result, handle: evolution.result }, history };
}

/**
 * The tool faces a cut or intersect of `target` by `tool` divides by (9.6):
 * those of the tool's lumps that meet the target. A lump elsewhere (another
 * line of text, a far copy of a pattern) divides nothing of it. A lump with a
 * face the boolean kept or changed into the result meets the target, as
 * `history` tells; only the others are measured.
 */
export function dividersOf(
  ctx: BuildContext,
  target: Live,
  tool: Live,
  history: OperationHistory,
): readonly ShapeKey[] {
  const { adapter } = ctx.ev;
  const { faces, solids } = adapter.topology(tool.shape);
  if (solids.length <= 1) return faces;
  const inResult = new Set([...history.faces.kept, ...history.faces.modified.keys()]);
  const away = new Set(
    solids
      .filter((s) => !s.faces.some((f) => inResult.has(f)))
      .filter((s) => !meets(ctx, adapter.handleOf(s.solid), target.handle))
      .flatMap((s) => s.faces),
  );
  return faces.filter((f) => !away.has(f));
}

/**
 * `tools` fused into one in a single kernel boolean (`refinedFuse`), named as
 * one step. Every tool is a target of the step, so a face several of them
 * merge into keeps the identity of the earliest created and the others
 * become its aliases (9.4).
 */
export function namedFuseAll(
  ctx: BuildContext,
  namer: FeatureNamer,
  tools: readonly Live[],
): { live: Live; history: OperationHistory } {
  const { adapter } = ctx.ev;
  const [first, ...rest] = tools as [Live, ...Live[]];
  const { evolution, check } = refinedFuse(ctx, [first], rest);
  const history = adapter.history(
    evolution,
    tools.map((t) => ({ shape: t.shape, use: 'target' as const })),
  );
  check(history);
  namer.step(history, { outputs: [], dividers: [] }, 'normal');
  return { live: { shape: history.result, handle: evolution.result }, history };
}

/** `tools` fused onto `target` in one kernel boolean (`refinedFuse`), named as one step. */
export function namedJoin(ctx: BuildContext, namer: FeatureNamer, target: Live, tools: readonly Live[]): Live {
  const { adapter } = ctx.ev;
  const { evolution, check } = refinedFuse(ctx, [target], tools);
  const history = adapter.history(evolution, [
    { shape: target.shape, use: 'target' },
    ...tools.map((t) => ({ shape: t.shape, use: 'tool' as const })),
  ]);
  check(history);
  namer.step(history, { outputs: [], dividers: [] }, 'normal');
  return { shape: history.result, handle: evolution.result };
}

/**
 * Faces followed through a feature's booleans, by what they stand for: a
 * face the step deleted is dropped, a modified one becomes its images, and
 * one the step did not touch stays.
 */
export class FaceTracker<K> {
  private readonly faces = new Map<K, Set<ShapeKey>>();

  track(key: K, faces: readonly ShapeKey[]): void {
    this.faces.set(key, new Set(faces));
  }

  follow(history: OperationHistory): void {
    const gone = new Set(history.faces.deleted);
    for (const [key, faces] of this.faces) {
      this.faces.set(
        key,
        new Set([...faces].flatMap((f) => (gone.has(f) ? [] : (history.faces.modified.get(f) ?? [f])))),
      );
    }
  }

  /** The tracked keys with a face among `faces`, in tracking order. */
  holding(faces: readonly ShapeKey[]): K[] {
    return [...this.faces].filter(([, held]) => faces.some((f) => held.has(f))).map(([key]) => key);
  }
}

function uniqueSorted(src: readonly SrcFact[]): SrcFact[] {
  const byText = new Map(src.map((f) => [JSON.stringify(f), f]));
  return [...byText.keys()].sort().map((key) => byText.get(key) as SrcFact);
}

/**
 * Applies `operation` to the feature's tools and finishes its namer. Every
 * boolean is named as it happens; a resulting solid then carries the target
 * bodies it holds (a join keeps the earliest-created, a cut's pieces get
 * sides), and a solid holding no target is a new body with the `src` of the
 * tools it holds.
 */
export function applyOperation(ctx: BuildContext, namer: FeatureNamer, tools: Tool[], operation: Json): void {
  const { values } = ctx.ev;
  runOperation(
    ctx,
    namer,
    tools,
    values.literal(operation.op, TEXT) as string,
    operation.targets as Json,
    values.literal(operation.keepTools, FLAG) === true,
  );
}

/**
 * An operation a feature type fixes itself, with no `operation` input: a hole always cuts.
 * With `keep`, a tool the operation would use up stays a new body under the
 * feature's names, and the operation uses up a copy of it made in place
 * (`copyInPlace`, step `keptToolStep`), as `core.boolean` keeps its tools.
 * A cut or intersect whose tool overlaps no target pauses rather than leave
 * a face split where the tool touches it.
 */
export function runOperation(
  ctx: BuildContext,
  namer: FeatureNamer,
  tools: Tool[],
  op: string,
  targetSet: Json,
  keep = false,
): void {
  const { ev, part } = ctx;
  const { adapter } = ev;
  if (tools.length === 0) throw new FeaturePause('the feature made no solid');
  if (!['new', 'join', 'cut', 'intersect'].includes(op)) throw new FeaturePause(`unknown operation ${op}`);
  const targets = op === 'new' ? [] : targetsOf(ctx, namer, targetSet);
  const solidsOf = (shape: ShapeRef) => adapter.topology(shape).solids;

  // Each tool and each target is told by its faces, followed through every boolean.
  const tracker = new FaceTracker<Tool | Live>();
  for (const t of [...tools, ...targets]) tracker.track(t, adapter.topology(t.shape).faces);
  const boolean = (kind: 'fuse' | 'cut' | 'intersect', a: Live, b: Live, use: 'tool' | 'target'): Live => {
    const { live, history } = namedBoolean(ctx, namer, kind, a, b, use);
    tracker.follow(history);
    return live;
  };
  const isTool = new Set<Tool | Live>(tools);
  const isTarget = new Set<Tool | Live>(targets);
  const created = (solid: { solid: ShapeKey; faces: readonly ShapeKey[] }): BodyOutcome => {
    const inside = tracker.holding(solid.faces).filter((t): t is Tool => isTool.has(t));
    if (inside.length === 0) throw new FeaturePause('a solid of the feature holds none of its tools');
    // A new body's `src` is the set of what its tools came from (9.4), sorted.
    return { solid: solid.solid, from: { create: uniqueSorted(inside.flatMap((t) => t.src)) } };
  };

  // Several tools of one feature are one tool: fused in one boolean, their merges named by creation key.
  let tool: Live = tools[0] as Live;
  if (tools.length > 1) {
    const { live, history } = namedFuseAll(ctx, namer, tools);
    tracker.follow(history);
    tool = live;
  }
  // Kept with its names, so a feature pattern can apply copies of it.
  const recorded = {
    shape: tool.shape,
    handle: tool.handle,
    op,
    targets: targetSet,
    names: namer.namesOf(tool.shape),
    ordinal: ctx.ordinal,
    keepTools: keep,
  };

  const outcomes: BodyOutcome[] = [];
  const asNewBody = () => {
    for (const solid of solidsOf(tool.shape)) outcomes.push(created(solid));
    part.shapes.set(tool.shape, tool.handle);
  };
  /** The tool the operation uses up: with `keep`, a copy of it in place, the tool staying a body; else the tool. */
  const usedUp = (): Live => {
    if (!keep) return tool;
    asNewBody();
    const copy: Tool = {
      ...copyInPlace(ctx, namer, tool, keptToolStep(ctx.id)),
      src: uniqueSorted(tools.flatMap((t) => t.src)),
    };
    tracker.track(copy, adapter.topology(copy.shape).faces);
    isTool.add(copy);
    return copy;
  };
  if (op === 'new' || (op === 'join' && targets.length === 0)) {
    asNewBody();
  } else if (op === 'join') {
    // The tool joins the targets it meets; a target it does not meet stays as it was, even where it touches one that joins.
    const met = targets.filter((t) => meets(ctx, tool.handle, t.handle));
    if (met.length === 0)
      ev.warnings.push({
        feature: ctx.id,
        message: 'it touches no body to join, so it is a body of its own',
      });
    // A tool that meets no target is a new body, kept or not.
    let acc = met.length > 0 ? usedUp() : tool;
    for (const target of met) {
      acc = boolean('fuse', target, acc, 'tool');
      part.shapes.delete(target.shape);
    }
    const solids = solidsOf(acc.shape);
    const carried = solids.map((solid) => tracker.holding(solid.faces).filter((t) => isTarget.has(t)));
    // A target the tool swallows whole keeps no face: it lives on in the solid that holds it.
    for (const target of met) {
      if (carried.some((c) => c.includes(target))) continue;
      const i = solids.findIndex((s) => meets(ctx, adapter.handleOf(s.solid), target.handle));
      if (i >= 0) (carried[i] as (Tool | Live)[]).push(target);
    }
    solids.forEach((solid, i) => {
      const held = carried[i] as (Tool | Live)[];
      outcomes.push(
        held.length > 0 ? { solid: solid.solid, from: { carry: held.map((t) => t.shape) } } : created(solid),
      );
    });
    part.shapes.set(acc.shape, acc.handle);
  } else {
    const used = targets.length > 0 ? usedUp() : tool;
    outcomes.push(...cutTargets(ctx, namer, op === 'cut' ? 'cut' : 'intersect', targets, used));
  }
  part.state = namer.finish(outcomes);
  part.tools.set(ctx.id, recorded);
}

/**
 * Cuts or intersects each of `targets` by `tool`, each one named step, and
 * returns the solids each target became. A cut that takes nothing from a
 * target leaves it as it was, under the names it had: not split where the
 * tool touches it, and not run at all where their boxes lie apart. A tool
 * that overlaps no target pauses.
 */
export function cutTargets(
  ctx: BuildContext,
  namer: FeatureNamer,
  kind: 'cut' | 'intersect',
  targets: readonly Live[],
  tool: Live,
): BodyOutcome[] {
  const { ev, part } = ctx;
  const outcomes: BodyOutcome[] = [];
  // Whether the tool overlaps a target: a cut takes some away, an intersect keeps some.
  let overlaps = false;
  for (const target of targets) {
    if (kind === 'cut' && boxesApart(ctx, target.handle, tool.handle)) continue;
    const { evolution, history } = seatedCut(ctx, kind, target, tool, 'tool');
    const overlap =
      (kind === 'cut' && takesAway(ctx, history, target, tool)) ||
      changedVolume(ctx, kind, target.handle, evolution.result);
    overlaps ||= overlap;
    if (kind === 'cut' && !overlap) {
      ev.kernel.release(evolution.result);
      continue;
    }
    const { live: result } = namedStep(ctx, namer, kind, target, tool, 'tool', evolution, { history });
    part.shapes.delete(target.shape);
    const solids = ev.adapter.topology(result.shape).solids;
    for (const solid of solids) outcomes.push({ solid: solid.solid, from: { carry: [target.shape] } });
    if (solids.length > 0) part.shapes.set(result.shape, result.handle);
  }
  if (!overlaps) throw new FeaturePause('no target body found to cut or intersect');
  return outcomes;
}

/**
 * Whether a cut's history shows it took some of `target` away: nothing of
 * it is left, or a face of the result is the tool's own. What a cut takes
 * away is bounded inside the target by the tool's faces, which no face of
 * the target lies on; a tool that only touches the target leaves at most
 * a face it shares with the target (`ownFaces`).
 */
function takesAway(ctx: BuildContext, history: OperationHistory, target: Live, tool: Live): boolean {
  const { adapter } = ctx.ev;
  if (adapter.topology(history.result).solids.length === 0) return true;
  return ownFaces(history, [adapter.topology(target.shape).faces, adapter.topology(tool.shape).faces])[1] === true;
}

/**
 * Whether a cut or intersect of the body `before` changed its volume, `after`
 * being its result: a cut by more than `SAME_VOLUME`, an intersect keeping
 * more than that. A volume on freeform faces can take seconds, so a cut asks
 * its history first (`takesAway`).
 */
function changedVolume(ctx: BuildContext, kind: 'cut' | 'intersect', before: ShapeHandle, after: ShapeHandle): boolean {
  const was = Math.abs(volumeOf(ctx, before));
  const is = Math.abs(volumeOf(ctx, after));
  return kind === 'cut' ? is < was * (1 - SAME_VOLUME) : is > was * SAME_VOLUME;
}
