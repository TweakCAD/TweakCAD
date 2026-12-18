/**
 * `core.loft` (appendix A): a solid through ordered sections, its walls named
 * after the segments of the sections each spans, then the operation. A section
 * is a closed loop; the holes of a region are not lofted. A point may start or
 * end the loft. A closed loft runs on from its last section back to its first
 * and has no caps.
 */
import { OcctError, type EvolutionData, type ShapeHandle } from 'occt-wasm';
import { startFeature, type ShapeKey, type SrcFact } from '@tweakcad/format';
import { HASH_BOUND } from '@tweakcad/kernel/src/namingAdapter.ts';
import { FLAG, FeaturePause, TEXT, registerBuilder, type BuildContext, type Json } from '../context';
import { applyOperation, type Tool } from '../operation';
import { pointOf } from '../places';
import { buildProfiles, edgeRoot, segmentOf } from '../profiles';
import { entitiesOf } from '../references';
import { matchLoops, type Loop, type Start, type V2 } from './loftMatch';

type V3 = readonly [number, number, number];
const v3 = (p: { x: number; y: number; z: number }): V3 => [p.x, p.y, p.z];
const xyz = (a: V3) => ({ x: a[0], y: a[1], z: a[2] });
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scaled = (a: V3, f: number): V3 => [a[0] * f, a[1] * f, a[2] * f];
const plus = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const unit = (a: V3): V3 => scaled(a, 1 / (Math.hypot(...a) || 1));

/** A section's plane: a point on it and two unit directions across it. */
interface SectionFrame {
  origin: V3;
  x: V3;
  y: V3;
}

/** Below this volume (mm³) a loft made no solid. */
const NO_VOLUME = 1e-9;

/** One row of `sections`, as the kernel takes it. */
interface Section {
  id: string;
  /** Null for a point. */
  wire: { ref: string; handle: ShapeHandle } | null;
  /** The frame the section is drawn in: its sketch's, or a face's own plane's; absent for a point or a curved face. */
  frame?: SectionFrame;
  vertex?: ShapeHandle;
  /** The `src` items of what an edge of the wire stands for. */
  segment: (edge: ShapeKey) => readonly SrcFact[];
  /** The `src` items of the region or face, for its cap and the body. */
  source: readonly SrcFact[];
}

function profileSection(ctx: BuildContext, id: string, profiles: Json): Section {
  const { kernel: k, adapter } = ctx.ev;
  const found = buildProfiles(ctx, profiles);
  if (found.length !== 1) throw new FeaturePause('a loft section is one region');
  const profile = found[0] as (typeof found)[number];
  const handle = k.outerWire(profile.face);
  return {
    id,
    wire: { ref: adapter.addShape(handle, `section:${id}`), handle },
    frame: { origin: profile.sketch.frame.origin, x: profile.sketch.frame.x, y: profile.sketch.frame.y },
    segment: (edge) => {
      const point = adapter.samplePoint(edge);
      if (!point) throw new FeaturePause('a section edge has no sample point');
      return segmentOf(profile, edgeRoot(profile, point));
    },
    source: [{ id: profile.regionId }],
  };
}

function faceSection(ctx: BuildContext, id: string, ref: Json): Section {
  const { kernel: k, adapter } = ctx.ev;
  const found = entitiesOf(ctx, ref, 'a loft section');
  const face = found[0];
  if (found.length !== 1 || face?.kind !== 'face')
    throw new FeaturePause('a loft section names something that is not a face');
  const handle = k.outerWire(adapter.handleOf(face.key));
  const plane = k.surfaceData(adapter.handleOf(face.key));
  return {
    id,
    wire: { ref: adapter.addShape(handle, `section:${id}`), handle },
    ...(plane.kind === 'plane'
      ? {
          frame: {
            origin: v3(plane.location),
            x: v3(plane.xDirection),
            y: cross(v3(plane.normal), v3(plane.xDirection)),
          },
        }
      : {}),
    segment: (edge) => [{ entity: adapter.keyIn(face.body, adapter.handleOf(edge)) }],
    source: [{ entity: face.key }],
  };
}

function pointSection(ctx: BuildContext, id: string, point: Json): Section {
  const [x, y, z] = pointOf(ctx, point);
  return { id, wire: null, vertex: ctx.ev.kernel.makeVertex(x, y, z), segment: () => [], source: [{ id }] };
}

function sectionOf(ctx: BuildContext, row: Json): Section {
  const id = row.id as string;
  const section = row.section as Json;
  if ('profiles' in section) return profileSection(ctx, id, section.profiles as Json);
  if ('face' in section) return faceSection(ctx, id, section.face as Json);
  return pointSection(ctx, id, section.point as Json);
}

/** Pauses on what the kernel's loft cannot do. */
function checkInputs(ctx: BuildContext): void {
  const { inputs } = ctx;
  const { values } = ctx.ev;
  if ((inputs.rails as Json[]).length > 0) throw new FeaturePause('a loft along rails is not built yet');
  if (((inputs.centerline as Json[] | undefined) ?? []).length > 0)
    throw new FeaturePause('a loft along a centerline is not built yet');
  const tangency = inputs.endTangency as Json | undefined;
  if (tangency && (values.literal(tangency.start, TEXT) !== 'free' || values.literal(tangency.end, TEXT) !== 'free')) {
    throw new FeaturePause('a loft with end tangency is not built yet');
  }
}

/**
 * The faces of one section edge that touch the section, each with its number
 * among those of its pair of sections. The list of a ruled loft runs from the
 * first pair of sections to the last, and a section touches the pair on each
 * side of it; on any other loft a face spans every section.
 */
export function touching(
  list: readonly ShapeKey[],
  index: number,
  pairs: number,
  ruled: boolean,
  closed: boolean,
): { face: ShapeKey; ordinal: number }[] {
  if (!ruled || pairs === 1) return list.map((face, ordinal) => ({ face, ordinal }));
  const size = list.length / pairs;
  const near = new Set(closed ? [(index + pairs - 1) % pairs, index % pairs] : [index - 1, index]);
  return list.flatMap((face, i) => (near.has(Math.floor(i / size)) ? [{ face, ordinal: i % size }] : []));
}

/** Within this, of a unit normal's length, section planes are parallel. */
const PARALLEL = 1e-9;
/** Within this (mm), two edge ends meet. */
const MEET = 1e-6;

/** One edge of a loop, turned to run the way the loop does: its start, end, and a point partway along. */
interface LoopEdge {
  edge: ShapeHandle;
  from: V3;
  to: V3;
  middle: V3;
}

/** A wire's edges in order round it, each turned to run the way the loop does. */
function chained(ctx: BuildContext, wire: ShapeHandle): LoopEdge[] | null {
  const { kernel: k } = ctx.ev;
  const edges = k.getSubShapes(wire, 'edge').map((edge) => {
    const { first, last } = k.curveParameters(edge);
    const [a, b] = [v3(k.curvePointAtParam(edge, first)), v3(k.curvePointAtParam(edge, last))];
    const middle = v3(k.curvePointAtParam(edge, (first + last) / 2));
    return k.shapeOrientation(edge) === 'reversed'
      ? { edge, from: b, to: a, middle }
      : { edge, from: a, to: b, middle };
  });
  const near = (p: V3, q: V3) => Math.hypot(...sub(p, q)) <= MEET;
  const order: LoopEdge[] = [];
  const left = [...edges];
  let end: V3 | undefined;
  while (left.length > 0) {
    const i = end === undefined ? 0 : left.findIndex((e) => near(e.from, end as V3) || near(e.to, end as V3));
    if (i < 0) return null;
    const e = left.splice(i, 1)[0] as (typeof edges)[number];
    if (end === undefined || near(e.from, end)) {
      order.push(e);
      end = e.to;
    } else {
      order.push({ edge: k.reverseShape(e.edge), from: e.to, to: e.from, middle: e.middle });
      end = e.from;
    }
  }
  return order;
}

/**
 * The wires of open-loft sections on parallel planes, each rebuilt to start at the corner
 * that pairs with the one before it as `matchLoops` matches them in their planes' own
 * frames; null where the sections are not all such loops with the same number of edges,
 * which the kernel pairs itself.
 */
function matchedWires(ctx: BuildContext, sections: readonly Section[]): ShapeHandle[] | null {
  const wired = sections.filter((s) => s.wire);
  if (wired.length < 2) return null;
  const loops: { edges: LoopEdge[]; loop: Loop }[] = [];
  let reference: V3 | undefined;
  for (const s of wired) {
    if (!s.frame) return null;
    const { origin, x } = s.frame;
    let { y } = s.frame;
    const normal = cross(x, y);
    reference ??= normal;
    const along = dot(normal, reference);
    if (Math.abs(along) < 1 - PARALLEL) return null;
    // A plane facing the other way reads the section mirrored; its frame is turned to face the first one's way.
    if (along < 0) y = [-y[0], -y[1], -y[2]];
    const flat = (p: V3): V2 => [dot(sub(p, origin), x), dot(sub(p, origin), y)];
    const edges = chained(ctx, (s.wire as { handle: ShapeHandle }).handle);
    if (!edges || (loops.length > 0 && edges.length !== (loops[0] as (typeof loops)[number]).edges.length)) return null;
    loops.push({ edges, loop: { corners: edges.map((e) => flat(e.from)), between: edges.map((e) => flat(e.middle)) } });
  }
  const starts = matchLoops(loops.map((l) => l.loop));
  return loops.map(({ edges }, i) => rewired(ctx, edges, starts[i] as Start));
}

/** A wire of a loop's edges, started at the corner `start` names and run the way it says. */
function rewired(ctx: BuildContext, edges: readonly LoopEdge[], { offset, reversed }: Start): ShapeHandle {
  const { kernel: k } = ctx.ev;
  const n = edges.length;
  const ordered: ShapeHandle[] = [];
  for (let j = 0; j < n; j++) {
    ordered.push(
      reversed
        ? k.reverseShape((edges[(((offset - 1 - j) % n) + n) % n] as LoopEdge).edge)
        : (edges[(offset + j) % n] as LoopEdge).edge,
    );
  }
  return k.makeWire(ordered);
}

/** Points along a loop edge, the way it runs, its start first and its end left out. */
function along(ctx: BuildContext, edge: ShapeHandle, count: number): V3[] {
  const { kernel: k } = ctx.ev;
  const { first, last } = k.curveParameters(edge);
  const backwards = k.shapeOrientation(edge) === 'reversed';
  return Array.from({ length: count }, (_, i) => {
    const t = i / count;
    return v3(k.curvePointAtParam(edge, backwards ? last + (first - last) * t : first + (last - first) * t));
  });
}

/** `v` turned the shortest way about the line through the origin that takes unit `a` to unit `b`, which are not opposite. */
function turned(v: V3, a: V3, b: V3): V3 {
  const axis = cross(a, b);
  return plus(plus(scaled(v, dot(a, b)), cross(axis, v)), scaled(axis, dot(axis, v) / (1 + dot(a, b))));
}

/** Points taken along each edge of a closed section to read which way it runs round. */
const SAMPLES = 8;

/**
 * The wires of a closed loft's sections, lined up as the loft runs through
 * them: each turned to run anticlockwise about the way the loft travels
 * through its plane (from the section before it towards the one after), and
 * started at the corner that pairs with the start of the one before it, a
 * circle at the point where that one starts. The sections are compared in
 * one frame carried from plane to plane by the turn between them, so the
 * frames their sketches happen to have play no part. Null where a section
 * has no plane, the sections differ in edges, or the loft runs along a
 * section's plane or turns back on itself.
 */
function closedWires(ctx: BuildContext, sections: readonly Section[]): ShapeHandle[] | null {
  const { kernel: k } = ctx.ev;
  const loops: { edges: LoopEdge[]; centre: V3; normal: V3; x: V3 }[] = [];
  for (const s of sections) {
    if (!s.wire || !s.frame) return null;
    const edges = chained(ctx, s.wire.handle);
    if (!edges || (loops.length > 0 && edges.length !== (loops[0] as (typeof loops)[number]).edges.length)) return null;
    const points = edges.flatMap((e) => along(ctx, e.edge, SAMPLES));
    const centre = scaled(points.reduce(plus, [0, 0, 0] as V3), 1 / points.length);
    loops.push({ edges, centre, normal: unit(cross(s.frame.x, s.frame.y)), x: s.frame.x });
  }
  const n = loops.length;
  const at = (i: number) => loops[((i % n) + n) % n] as (typeof loops)[number];
  // Each normal faces the way the loft travels through its section.
  for (let i = 0; i < n; i++) {
    const travel = sub(at(i + 1).centre, at(i - 1).centre);
    const facing = dot(at(i).normal, travel);
    if (Math.abs(facing) <= PARALLEL * Math.hypot(...travel)) return null;
    if (facing < 0) at(i).normal = scaled(at(i).normal, -1);
  }
  const flats: Loop[] = [];
  let x = at(0).x;
  for (let i = 0; i < n; i++) {
    const loop = at(i);
    if (i > 0) {
      if (dot(at(i - 1).normal, loop.normal) <= -1 + PARALLEL) return null;
      x = unit(turned(x, at(i - 1).normal, loop.normal));
    }
    const y = cross(loop.normal, x);
    const flat = (p: V3): V2 => [dot(sub(p, loop.centre), x), dot(sub(p, loop.centre), y)];
    // Anticlockwise about the normal, read from the points along it.
    const ring = loop.edges.flatMap((e) => along(ctx, e.edge, SAMPLES)).map(flat);
    let area = 0;
    ring.forEach((p, j) => {
      const q = ring[(j + 1) % ring.length] as V2;
      area += p[0] * q[1] - q[0] * p[1];
    });
    if (area < 0) {
      loop.edges = [...loop.edges]
        .reverse()
        .map((e) => ({ edge: k.reverseShape(e.edge), from: e.to, to: e.from, middle: e.middle }));
    }
    // A circle starts where the one before starts, turned about its own axis.
    const prior = flats[i - 1];
    const only = loop.edges[0] as LoopEdge;
    if (prior && loop.edges.length === 1 && k.curveType(only.edge) === 'circle') {
      const [want, have] = [prior.corners[0] as V2, flat(only.from)];
      const angle = Math.atan2(want[1], want[0]) - Math.atan2(have[1], have[0]);
      const edge = k.rotate(only.edge, { point: xyz(loop.centre), direction: xyz(loop.normal) }, angle);
      const [from, middle] = along(ctx, edge, 2) as [V3, V3];
      loop.edges = [{ edge, from, to: from, middle }];
    }
    flats.push({ corners: loop.edges.map((e) => flat(e.from)), between: loop.edges.map((e) => flat(e.middle)) });
  }
  const starts = matchLoops(flats);
  return loops.map(({ edges }, i) => rewired(ctx, edges, starts[i] as Start));
}

registerBuilder('core.loft', (ctx) => {
  const { inputs, id, ordinal } = ctx;
  const { kernel: k, adapter, names, values } = ctx.ev;
  checkInputs(ctx);
  const ruled = values.literal(inputs.ruled, FLAG) === true;
  const closed = values.literal(inputs.closed, FLAG) === true;
  const sections = (inputs.sections as Json[]).map((row) => sectionOf(ctx, row));
  if (closed && sections.length < 3) throw new FeaturePause('a closed loft has at least three sections');
  if (sections.some((s, i) => !s.wire && ((i > 0 && i < sections.length - 1) || closed))) {
    throw new FeaturePause('a point only starts or ends a loft');
  }
  if (!sections.some((s) => s.wire)) throw new FeaturePause('a loft has a section that is not a point');
  // An open loft between loops of as many edges on parallel planes pairs them as each plane's frame reads them;
  // a closed one lines them up as it runs through them.
  const matched = closed ? closedWires(ctx, sections) : matchedWires(ctx, sections);
  if (matched) {
    let i = 0;
    for (const s of sections) {
      if (!s.wire) continue;
      const handle = matched[i++] as ShapeHandle;
      s.wire = { ref: adapter.addShape(handle, `section:${s.id}:matched`), handle };
    }
  }
  const wires = sections.flatMap((s) => (s.wire ? [s.wire] : []));
  const handles = wires.map((w) => w.handle);
  // The sections of a closed loft are lined up edge by edge, and without that they can twist into a smaller solid.
  if (closed && new Set(handles.map((h) => k.getSubShapes(h, 'edge').length)).size > 1) {
    throw new FeaturePause('the sections of a closed loft have the same number of edges');
  }
  const [first, last] = [sections[0] as Section, sections[sections.length - 1] as Section];

  const namer = startFeature(ctx.part.state, { feature: id, ordinal }, adapter, names);
  let evolution: EvolutionData;
  try {
    evolution = k.loftWithHistory(
      closed ? [...handles, handles[0] as ShapeHandle] : handles,
      true,
      ruled,
      [],
      HASH_BOUND,
      {
        ...(first.vertex === undefined ? {} : { start: first.vertex }),
        ...(last.vertex === undefined ? {} : { end: last.vertex }),
        ...(matched ? { matched: true } : {}),
      },
    );
  } catch (e) {
    if (e instanceof OcctError) throw new FeaturePause(`the kernel could not loft the sections: ${e.message}`);
    throw e;
  }
  if (
    k.getShapeType(evolution.result) !== 'solid' ||
    !k.isValid(evolution.result) ||
    k.getVolume(evolution.result) <= NO_VOLUME
  ) {
    throw new FeaturePause('the loft makes no solid: its sections twist against each other');
  }
  const history = adapter.sweepHistory(
    evolution,
    wires.map((w) => w.ref),
    `tool:${id}`,
  );

  // Each face's `src`: its sections in table order, then its number in the first.
  const pairs = sections.length - 1 + (closed ? 1 : 0);
  const spans = new Map<ShapeKey, { src: SrcFact[]; ordinal: number }>();
  sections.forEach((section, index) => {
    if (!section.wire) return;
    for (const { key, kind } of adapter.subShapes(section.wire.ref)) {
      if (kind !== 'edge') continue;
      for (const { face, ordinal: at } of touching(history.facesFromEdge.get(key) ?? [], index, pairs, ruled, closed)) {
        const span = spans.get(face) ?? { src: [], ordinal: at };
        span.src.push({ id: section.id }, ...section.segment(key));
        spans.set(face, span);
      }
    }
  });
  const outputs: { entity: ShapeKey; role: string; src: SrcFact[] }[] = [];
  for (const [face, { src, ordinal: at }] of spans)
    outputs.push({ entity: face, role: 'side', src: [...src, { index: at }] });
  for (const f of history.caps?.first ?? [])
    outputs.push({ entity: f, role: 'start', src: [{ id: first.id }, ...first.source] });
  for (const f of history.caps?.last ?? [])
    outputs.push({ entity: f, role: 'end', src: [{ id: last.id }, ...last.source] });
  namer.step(history, { outputs, dividers: [] });

  const tool: Tool = { shape: history.result, handle: evolution.result, src: sections.flatMap((s) => s.source) };
  applyOperation(ctx, namer, [tool], inputs.operation as Json);
});
