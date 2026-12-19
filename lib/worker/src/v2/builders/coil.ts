/**
 * `core.coil` (appendix A): a section swept along a helix about the axis.
 *
 * With sketch profiles the helix passes through each region's centre, which
 * sets its radius and where it starts; `diameter`, when given, must agree.
 * The body is named as a new tool: walls by section, as made.
 *
 * With a section shape the helix has the coil's diameter and starts at the
 * axis point, on the side the part's x axis points to across the axis (its
 * y axis when x lies along the axis). The shape stands in the plane through
 * the axis, centred on the helix where it starts, and is swept with the
 * helix's own frame, so it stays in a plane through the axis all along.
 * Its walls are named by the side of the shape they come from, its ends as
 * the coil's start and end.
 */
import { OcctError, SweepMode, type EvolutionData, type ShapeHandle } from 'occt-wasm';
import {
  COIL_SECTIONS,
  startFeature,
  type FeatureNamer,
  type OperationHistory,
  type ShapeKey,
  type ShapeRef,
  type SrcFact,
} from '@tweakcad/format';
import { HASH_BOUND } from '@tweakcad/kernel/src/namingAdapter.ts';
import {
  FeaturePause,
  LENGTH,
  RATIO,
  add,
  cross,
  dot,
  kv,
  norm,
  registerBuilder,
  scale,
  sub,
  type BuildContext,
  type Json,
  type V3,
} from '../context';
import { applyOperation, type Tool } from '../operation';
import { axisOf, frameAlong } from '../places';
import { buildProfiles } from '../profiles';

const HAND = { type: 'choice', options: ['right', 'left'] } as const;
const SECTION = { type: 'choice', options: COIL_SECTIONS } as const;

/** A new shape's history: every face and edge is added. */
function madeHistory(ctx: BuildContext, shape: ShapeRef): OperationHistory {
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

/** How far the coil climbs each turn, and how far in all. */
interface Advance {
  pitch: number;
  height: number;
}

/** The pitch and height `advance` and `height` give: two of turns, pitch and height, the third worked out. */
function advanceOf(ctx: BuildContext): Advance {
  const { inputs } = ctx;
  const { values } = ctx.ev;
  const advance = inputs.advance as Json;
  const turns = (t: unknown) => {
    const n = values.number(t, RATIO);
    if (!(n > 0)) throw new FeaturePause('a coil has more than 0 turns');
    return n;
  };
  let pitch: number;
  let height: number;
  if ('turnsAndPitch' in advance) {
    const a = advance.turnsAndPitch as Json;
    pitch = values.number(a.p, LENGTH);
    height = turns(a.t) * pitch;
  } else if ('turns' in advance) {
    height = values.number(inputs.height, LENGTH);
    pitch = height / turns((advance.turns as Json).t);
  } else {
    pitch = values.number((advance.pitch as Json).p, LENGTH);
    height = values.number(inputs.height, LENGTH);
  }
  if (!(pitch > 0) || !(height > 0)) throw new FeaturePause('a coil has a pitch and a height of more than 0');
  return { pitch, height };
}

/** The helix about the line through `foot` along `direction`, turned to start on the side `radial` points to. */
function helixFrom(
  ctx: BuildContext,
  foot: V3,
  direction: V3,
  radial: V3,
  radius: number,
  { pitch, height }: Advance,
): ShapeHandle {
  const { kernel: k, values } = ctx.ev;
  const handedness = ctx.inputs.handedness;
  const left = handedness !== undefined && values.literal(handedness, HAND) === 'left';
  const wire = k.makeHelixWireHanded(kv(foot), kv(direction), pitch, height, radius, left);
  // The helix starts where the kernel puts it; turn it to the section.
  const first = k.getSubShapes(wire, 'edge')[0] as ShapeHandle;
  const { first: t0 } = k.curveParameters(first);
  const at = k.curvePointAtParam(first, t0);
  const start = sub([at.x, at.y, at.z], foot);
  const turn = Math.atan2(dot(cross(start, radial), direction), dot(start, radial));
  return k.rotate(wire, { point: kv(foot), direction: kv(direction) }, turn);
}

function kernelPause(e: unknown): never {
  if (e instanceof OcctError) throw new FeaturePause(`the kernel could not sweep the coil: ${e.message}`);
  throw e;
}

/** One tool for each profile region: the region swept along a helix through its centre. */
function profileTools(ctx: BuildContext, namer: FeatureNamer, advance: Advance): Tool[] {
  const { inputs, id } = ctx;
  const { kernel: k, adapter } = ctx.ev;
  const axis = axisOf(ctx, inputs.axis as Json);
  return buildProfiles(ctx, (inputs.section as Json).profiles as Json).map((profile, n) => {
    const box = k.getBoundingBox(profile.face);
    const centre: V3 = [(box.xmin + box.xmax) / 2, (box.ymin + box.ymax) / 2, (box.zmin + box.zmax) / 2];
    const along = dot(sub(centre, axis.point), axis.direction);
    const foot = add(axis.point, scale(axis.direction, along));
    const radial = sub(centre, foot);
    const radius = norm(radial);
    if (!(radius > 0)) throw new FeaturePause('a coil section lies on its axis');
    try {
      const spine = helixFrom(ctx, foot, axis.direction, radial, radius, advance);
      const tool = k.sweepFull(k.outerWire(profile.face), spine, { mode: SweepMode.Frenet });
      if (!k.isValid(tool) || k.getVolume(tool) <= 0) throw new FeaturePause('the coil makes no solid');
      const ref = adapter.addShape(tool, `coil:${id}:${n}`);
      const history = madeHistory(ctx, ref);
      namer.step(history, {
        outputs: adapter
          .topology(ref)
          .faces.map((entity) => ({ entity, role: 'side', src: [{ id: profile.regionId }] })),
        dividers: [],
      });
      return { shape: ref, handle: tool, src: [{ id: profile.regionId }] };
    } catch (e) {
      return kernelPause(e);
    }
  });
}

/**
 * The corners of a section shape of side `size`, as (radial, axial) offsets
 * from its centre, in the order its sides are numbered; null for a circle.
 * A triangle is equilateral with one side along the axis, its point away
 * from the axis (external) or towards it (internal), centred on its box.
 */
export function sectionCorners(kind: string, size: number): [number, number][] | null {
  const s = size / 2;
  const h = (size * Math.sqrt(3)) / 4;
  switch (kind) {
    case 'square':
      return [
        [-s, -s],
        [s, -s],
        [s, s],
        [-s, s],
      ];
    case 'triangleExternal':
      return [
        [-h, -s],
        [h, 0],
        [-h, s],
      ];
    case 'triangleInternal':
      return [
        [h, -s],
        [h, s],
        [-h, 0],
      ];
    case 'round':
      return null;
    default:
      throw new FeaturePause(`a coil section ${kind} is not built`);
  }
}

/** How far a section shape of side `size` reaches from its centre: across the axis, and along it. */
export function sectionReach(kind: string, size: number): { radial: number; axial: number } {
  const corners = sectionCorners(kind, size);
  if (!corners) return { radial: size / 2, axial: size / 2 };
  return {
    radial: Math.max(...corners.map(([a]) => Math.abs(a))),
    axial: Math.max(...corners.map(([, b]) => Math.abs(b))),
  };
}

/**
 * A circle across the helix, centred on it, its seam at the point farthest
 * from the axis. The seam runs along the coil as an edge, which there lies on
 * no cylinder of the coil's own diameter: a body that size would otherwise
 * hold an edge of the coil on its face, which booleans cannot resolve.
 */
function circleSection(ctx: BuildContext, centre: V3, radial: V3, direction: V3, radius: number): ShapeHandle {
  const { kernel: k } = ctx.ev;
  const normal = cross(radial, direction);
  const circle = k.makeCircleEdge(kv(centre), kv(normal), radius);
  const p = k.curvePointAtParam(circle, k.curveParameters(circle).first);
  const seam = sub([p.x, p.y, p.z], centre);
  const turn = Math.atan2(dot(cross(seam, radial), normal), dot(seam, radial));
  return k.rotate(circle, { point: kv(centre), direction: kv(normal) }, turn);
}

/** The tool of a section shape swept along a helix of the coil's diameter. */
function shapeTool(ctx: BuildContext, namer: FeatureNamer, advance: Advance): Tool {
  const { inputs, id } = ctx;
  const { kernel: k, adapter, values } = ctx.ev;
  const shape = (inputs.section as Json).shape as Json;
  const kind = values.literal(shape.kind, SECTION) as string;
  const size = values.number(shape.size, LENGTH);
  const diameter = values.number(inputs.diameter, LENGTH);
  if (!(size > 0)) throw new FeaturePause('a coil section has a size of more than 0');
  if (!(diameter > 0)) throw new FeaturePause('a coil has a diameter of more than 0');
  const radius = diameter / 2;
  const reach = sectionReach(kind, size);
  if (reach.radial >= radius) throw new FeaturePause('the coil section reaches its axis: make the diameter larger');
  if (2 * reach.axial >= advance.pitch)
    throw new FeaturePause("the coil's turns run into each other: make the pitch larger than the section");

  const axis = axisOf(ctx, inputs.axis as Json);
  const radial = frameAlong(axis.point, axis.direction).x;
  const centre = add(axis.point, scale(radial, radius));
  const at = ([a, b]: [number, number]): V3 => add(centre, add(scale(radial, a), scale(axis.direction, b)));
  const corners = sectionCorners(kind, size);
  const edges = corners
    ? corners.map((c, i) => k.makeLineEdge(kv(at(c)), kv(at(corners[(i + 1) % corners.length] as [number, number]))))
    : [circleSection(ctx, centre, radial, axis.direction, size / 2)];
  const wire = k.makeWire(edges);
  const wireRef = adapter.addShape(wire, `coil:${id}:section`);
  let evolution: EvolutionData;
  try {
    const spine = helixFrom(ctx, axis.point, axis.direction, radial, radius, advance);
    evolution = k.sweepWithHistory(wire, spine, [], HASH_BOUND, { mode: SweepMode.FixedUp, up: kv(axis.direction) });
  } catch (e) {
    return kernelPause(e);
  }
  const tool = evolution.result;
  if (k.getShapeType(tool) !== 'solid' || !k.isValid(tool) || k.getVolume(tool) <= 0)
    throw new FeaturePause('the coil makes no solid');
  const history = adapter.sweepHistory(evolution, wireRef, `coil:${id}`);
  // A wall is named by the side it is swept from: the side whose middle lies nearest its edge's sample.
  const middles = corners
    ? corners.map((c, i) => {
        const [a, b] = corners[(i + 1) % corners.length] as [number, number];
        return at([(c[0] + a) / 2, (c[1] + b) / 2]);
      })
    : [];
  const sideOf = (edge: ShapeKey): SrcFact[] => {
    if (middles.length === 0) return [];
    const p = adapter.samplePoint(edge);
    if (!p) throw new FeaturePause('a coil section edge has no sample point');
    const far = middles.map((m) => norm(sub(m, p as V3)));
    return [{ index: far.indexOf(Math.min(...far)) }];
  };
  const outputs: { entity: ShapeKey; role: string; src: SrcFact[] }[] = [];
  for (const [edge, walls] of history.facesFromEdge)
    for (const wall of walls) outputs.push({ entity: wall, role: 'side', src: sideOf(edge) });
  for (const f of history.caps?.first ?? []) outputs.push({ entity: f, role: 'start', src: [] });
  for (const f of history.caps?.last ?? []) outputs.push({ entity: f, role: 'end', src: [] });
  namer.step(history, { outputs, dividers: [] });
  return { shape: history.result, handle: tool, src: [{ index: 0 }] };
}

registerBuilder('core.coil', (ctx) => {
  const { inputs, id, ordinal, part } = ctx;
  const { adapter, names } = ctx.ev;
  const advance = advanceOf(ctx);
  const namer = startFeature(part.state, { feature: id, ordinal }, adapter, names);
  const tools =
    'shape' in (inputs.section as Json) ? [shapeTool(ctx, namer, advance)] : profileTools(ctx, namer, advance);
  applyOperation(ctx, namer, tools, inputs.operation as Json);
});
