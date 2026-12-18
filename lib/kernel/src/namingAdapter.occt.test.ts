/**
 * The adapter's contract with occt-wasm, against the real kernel. Each case
 * pins something the naming engine relies on, so a kernel bump that changes an
 * answer fails here first. Expected values come from the models' own numbers.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { BooleanOp, OcctError, OcctKernel, type EvolutionData, type ShapeHandle } from 'occt-wasm';
import type { OperationHistory, ShapeKey, ShapeRef, Vec3 } from '@tweakcad/format';
import { HASH_BOUND, NamingAdapter, NamingAdapterError } from './namingAdapter.ts';
import { agreedSign, cross, distance, dot, firstClearPoint, sub } from './namingAdapterGeometry.ts';
import { sampleSequence } from '@tweakcad/format';

let k: OcctKernel;
let adapter: NamingAdapter;

beforeAll(async () => {
  k = await OcctKernel.init();
});

function start(hashBound?: number): NamingAdapter {
  adapter = new NamingAdapter(k, hashBound);
  return adapter;
}

afterEach(() => {
  adapter?.dispose();
  k.releaseAll();
});

const box = (x: number, y: number, z: number, a: number, b: number, c: number): ShapeHandle =>
  k.makeBoxFromCorners({ x, y, z }, { x: x + a, y: y + b, z: z + c });

const close = (a: readonly number[], b: readonly number[], digits = 9): void => {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expect(v).toBeCloseTo(b[i] as number, digits));
};

/** Keys of a shape's faces whose centroid passes a test. */
function facesWhere(ref: ShapeRef, test: (c: Vec3) => boolean): ShapeKey[] {
  return adapter.topology(ref).faces.filter((face) => test(adapter.measures(face).centroid as Vec3));
}

function faceAt(ref: ShapeRef, centroid: Vec3): ShapeKey {
  const found = facesWhere(ref, (c) => Math.hypot(c[0] - centroid[0], c[1] - centroid[1], c[2] - centroid[2]) < 1e-6);
  expect(found).toHaveLength(1);
  return found[0] as ShapeKey;
}

/** The input keys that an operation's result is built from, checked for the rule that every key exists. */
function expectKeysExist(history: OperationHistory): void {
  const inputs = history.inputs.map((input) => adapter.topology(input.shape));
  const inFaces = new Set(inputs.flatMap((t) => t.faces));
  const inEdges = new Set(inputs.flatMap((t) => t.edges.map((e) => e.edge)));
  const result = adapter.topology(history.result);
  const outFaces = new Set(result.faces);
  const outEdges = new Set(result.edges.map((e) => e.edge));

  for (const key of [...history.faces.deleted, ...history.faces.modified.keys()]) expect(inFaces.has(key)).toBe(true);
  for (const key of [...history.edges.deleted, ...history.edges.modified.keys()]) expect(inEdges.has(key)).toBe(true);
  for (const key of history.faces.kept) expect(inFaces.has(key) && outFaces.has(key)).toBe(true);
  for (const key of history.edges.kept) expect(inEdges.has(key) && outEdges.has(key)).toBe(true);
  for (const key of [...history.faces.added, ...[...history.faces.modified.values()].flat()])
    expect(outFaces.has(key)).toBe(true);
  for (const key of [...history.edges.added, ...[...history.edges.modified.values()].flat()])
    expect(outEdges.has(key)).toBe(true);
  for (const [from, faces] of history.facesFromFace) {
    expect(inFaces.has(from)).toBe(true);
    for (const face of faces) expect(outFaces.has(face)).toBe(true);
  }
  for (const [from, faces] of history.facesFromEdge) {
    expect(inEdges.has(from)).toBe(true);
    for (const face of faces) expect(outFaces.has(face)).toBe(true);
  }
}

/** Every input key is accounted for once: kept, modified or deleted. */
function expectInputsPartitioned(history: OperationHistory): void {
  const inputs = history.inputs.map((input) => adapter.topology(input.shape));
  const faces = new Set(inputs.flatMap((t) => t.faces));
  const edges = new Set(inputs.flatMap((t) => t.edges.map((e) => e.edge)));
  const count = (h: OperationHistory['faces']): number => h.kept.length + h.modified.size + h.deleted.length;
  expect(count(history.faces)).toBe(faces.size);
  expect(count(history.edges)).toBe(edges.size);
}

/** Run one `*WithHistory` call on registered inputs. */
function step(
  shapes: readonly ShapeHandle[],
  run: (hashes: number[], bound: number) => EvolutionData,
): { refs: ShapeRef[]; history: OperationHistory } {
  const refs = shapes.map((shape) => adapter.addShape(shape));
  const evolution = run(adapter.faceHashes(refs), adapter.hashBound);
  const history = adapter.history(
    evolution,
    refs.map((shape, i) => ({ shape, use: i === 0 ? ('target' as const) : ('tool' as const) })),
  );
  expectKeysExist(history);
  expectInputsPartitioned(history);
  return { refs, history };
}

/** The kernel shape a history's result was registered from. */
function evolutionResult(history: OperationHistory): ShapeHandle {
  return adapter.handleOf(adapter.subShapes(history.result)[0]?.key as ShapeKey);
}

/** A face's sample point really lies inside it. */
function expectSampleInside(face: ShapeKey): void {
  const p = adapter.samplePoint(face);
  expect(p).not.toBeNull();
  const point = { x: (p as Vec3)[0], y: (p as Vec3)[1], z: (p as Vec3)[2] };
  const h = adapter.handleOf(face);
  const { u, v } = k.uvFromPoint(h, point);
  const bounds = k.uvBounds(h);
  const wrapped = u < bounds.uMin ? u + 2 * Math.PI : u > bounds.uMax ? u - 2 * Math.PI : u;
  expect(k.classifyPointOnFace(h, wrapped, v)).toBe('in');
  const vertex = k.makeVertex(point.x, point.y, point.z);
  expect(k.distanceBetween(vertex, h)).toBeLessThan(1e-7);
}

describe('kernel behaviour the adapter relies on', () => {
  it('gives the same box built twice different hashes', () => {
    const a = k.subShapeHashes(box(0, 0, 0, 10, 10, 10), 'face', HASH_BOUND);
    const b = k.subShapeHashes(box(0, 0, 0, 10, 10, 10), 'face', HASH_BOUND);
    start();
    expect(a.filter((h) => b.includes(h))).toEqual([]);
  });

  it('keeps every hash below 2^31 and ignores orientation in it', () => {
    const shape = box(0, 0, 0, 10, 10, 10);
    const face = k.getSubShapes(shape, 'face')[0] as ShapeHandle;
    start();
    for (const h of k.subShapeHashes(shape, 'edge', HASH_BOUND)) expect(h).toBeLessThan(2 ** 31);
    expect(k.hashCode(k.reverseShape(face), HASH_BOUND)).toBe(k.hashCode(face, HASH_BOUND));
  });

  it('lists as deleted edges a fillet left in the result, which the adapter ignores', () => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const ref = adapter.addShape(shape);
    const edge = adapter.topology(ref).edges.find((e) => {
      const m = adapter.measures(e.edge).midpoint as Vec3;
      return m[2] === 10 && m[1] === 0;
    });
    const evolution = k.filletWithHistory(
      shape,
      [adapter.handleOf(edge?.edge as ShapeKey)],
      1,
      adapter.faceHashes([ref]),
      HASH_BOUND,
    );
    const resultHashes = new Set(k.subShapeHashes(evolution.result, 'edge', HASH_BOUND));
    expect(evolution.edgeDeleted.filter((h) => resultHashes.has(h)).length).toBeGreaterThan(0);

    const history = adapter.history(evolution, [{ shape: ref, use: 'target' }]);
    expectKeysExist(history);
    expect(history.edges.deleted).toEqual([edge?.edge]);
  });

  it('lists generated sub-shapes outside the result in a boolean, which the indexed lists leave out', () => {
    start();
    const a = box(0, 0, 0, 30, 10, 10);
    const b = box(10, -1, 5, 5, 12, 6);
    const refs = [adapter.addShape(a), adapter.addShape(b)];
    const evolution = k.cutWithHistory(a, b, adapter.faceHashes(refs), HASH_BOUND);
    const faces = new Set(k.subShapeHashes(evolution.result, 'face', HASH_BOUND));
    const listed: number[] = [];
    for (let i = 0; i < evolution.generated.length; i += 2 + (evolution.generated[i + 1] as number)) {
      listed.push(...evolution.generated.slice(i + 2, i + 2 + (evolution.generated[i + 1] as number)));
    }
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((h) => !faces.has(h)).length).toBeGreaterThan(0);
    // The indexed list names the same sub-shapes, less those the result does not hold.
    const held = new Set(
      (['face', 'edge', 'vertex'] as const).flatMap((kind) => k.subShapeHashes(evolution.result, kind, HASH_BOUND)),
    );
    let indexed = 0;
    for (let i = 0; i < evolution.generatedIndexed.length; i += 3 + 2 * (evolution.generatedIndexed[i + 2] as number)) {
      indexed += evolution.generatedIndexed[i + 2] as number;
    }
    expect(indexed).toBe(listed.filter((h) => held.has(h)).length);

    const history = adapter.history(evolution, [
      { shape: refs[0] as ShapeRef, use: 'target' },
      { shape: refs[1] as ShapeRef, use: 'tool' },
    ]);
    expectKeysExist(history);
    expect(history.facesFromFace.size).toBe(0);
  });

  it('counts a boundary point as inside a solid', () => {
    start();
    expect(k.containsPoint(box(0, 0, 0, 10, 10, 10), { x: 10, y: 5, z: 5 })).toBe(true);
  });

  it('does not trim a face projection, and stops an edge projection short of its ends', () => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const ref = adapter.addShape(shape);
    const top = faceAt(ref, [5, 5, 10]);
    const foot = k.projectPointOnFace(adapter.handleOf(top), { x: 50, y: 5, z: 20 });
    expect(foot.x).toBeCloseTo(50, 9);
    const edge = adapter.topology(ref).edges[0]?.edge as ShapeKey;
    expect(() => k.projectPointOnEdge(adapter.handleOf(edge), { x: 500, y: 600, z: 700 })).toThrow();
  });

  it('shares no hash through a rigid transform', () => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const moved = k.transform(shape, [1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 0]);
    const before = k.subShapeHashes(shape, 'face', HASH_BOUND);
    expect(k.subShapeHashes(moved, 'face', HASH_BOUND).filter((h) => before.includes(h))).toEqual([]);
  });

  it('has no direct read of a circle or a cylinder', () => {
    start();
    const circle = k.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 2);
    expect(() => k.getNurbsCurveData(circle)).toThrow();
    const wall = k
      .getSubShapes(k.makeCylinder(3, 20), 'face')
      .find((f) => k.surfaceType(f) === 'cylinder') as ShapeHandle;
    expect(Object.keys(k.getFaceCylinderData(wall) ?? {}).sort()).toEqual(['isDirect', 'radius']);
  });

  it('hands out a sub-shape handle that outlives its parent', () => {
    start();
    const shape = box(0, 0, 0, 2, 3, 4);
    const ref = adapter.addShape(shape);
    const solid = adapter.topology(ref).solids[0]?.solid as ShapeKey;
    k.release(shape);
    expect(adapter.measures(solid).volume).toBeCloseTo(24, 9);
  });
});

describe('keys', () => {
  it('walks and reads a shape whose sub-shapes all share one hash, as with every hash apart', () => {
    // A plate with a hole: an inner loop, and a seam used twice by the hole's wall.
    const hole = k.located(k.makeCylinder(3, 20), [1, 0, 0, 10, 0, 1, 0, 10, 0, 0, 1, -5]);
    const shape = k.cutWithHistory(box(0, 0, 0, 30, 20, 5), hole, [], HASH_BOUND).result;
    const reference = new NamingAdapter(k);
    try {
      const want = reference.addShape(shape);
      start(1);
      const ref = adapter.addShape(shape);
      const topology = adapter.topology(ref);
      expect(adapter.subShapes(ref)).toEqual(reference.subShapes(want));
      expect(topology).toEqual(reference.topology(want));
      expect(topology.faces).toHaveLength(7);
      expect(topology.edges.filter((e) => e.form === 'seam')).toHaveLength(1);
      for (const face of topology.faces) {
        expect(adapter.faceGeometry(face)).toEqual(reference.faceGeometry(face));
        expect(adapter.measures(face)).toEqual(reference.measures(face));
        expect(adapter.keyIn(ref, adapter.handleOf(face))).toBe(face);
      }
      for (const { edge } of topology.edges) {
        expect(adapter.edgeGeometry(edge)).toEqual(reference.edgeGeometry(edge));
        expect(adapter.keyIn(ref, adapter.handleOf(edge))).toBe(edge);
      }
      expect(adapter.measures(topology.solids[0]?.solid as ShapeKey).volume).toBeCloseTo(3000 - 45 * Math.PI, 6);

      // A second shape holding the same sub-shapes takes them over by key, colliding hashes or not.
      expect(adapter.topology(adapter.addShape(shape))).toEqual(topology);
    } finally {
      reference.dispose();
    }
  });

  it('tells apart sub-shapes of two shapes that share a hash', () => {
    const a = box(0, 0, 0, 10, 10, 10);
    const b = box(30, 0, 0, 10, 10, 10);
    const KINDS = ['vertex', 'edge', 'wire', 'face', 'shell', 'solid'] as const;
    const hashes = (shape: ShapeHandle, bound: number) =>
      KINDS.map((kind) => {
        const subs = k.getSubShapes(shape, kind);
        const out = subs.map((s) => k.hashCode(s, bound));
        for (const s of subs) k.release(s);
        return out;
      });
    // A bound under which each box is clean on its own but a vertex, edge or face of one shares a hash with the other's.
    let bound = 0;
    for (let m = 50; m < 5000 && bound === 0; m++) {
      const [ha, hb] = [hashes(a, m), hashes(b, m)];
      const clean = (h: number[][]) => h.every((kind) => new Set(kind).size === kind.length);
      const shared = ha.some((kind, i) => kind.some((h) => (hb[i] as number[]).includes(h)));
      if (clean(ha) && clean(hb) && shared) bound = m;
    }
    expect(bound).toBeGreaterThan(0);
    start(bound);
    const [ra, rb] = [adapter.addShape(a), adapter.addShape(b)];
    k.release(a);
    k.release(b);
    const [fa, fb] = [adapter.topology(ra).faces, adapter.topology(rb).faces];
    expect([fa.length, fb.length]).toEqual([6, 6]);
    expect(fa.filter((f) => fb.includes(f))).toEqual([]);
    const area = (faces: ShapeKey[]) => faces.reduce((sum, f) => sum + (adapter.measures(f).area as number), 0);
    expect(area(fa)).toBeCloseTo(600, 6);
    expect(area(fb)).toBeCloseTo(600, 6);
  });

  it('releases every handle of a shape whose sub-shapes collide, once disposed', () => {
    start(1);
    const shape = box(0, 0, 0, 10, 10, 10);
    const held = k.shapeCount;
    adapter.addShape(shape);
    expect(k.shapeCount).toBeGreaterThan(held);
    adapter.dispose();
    expect(k.shapeCount).toBe(held);
  });

  it('enters each kind of sub-shape in the order the kernel lists them', () => {
    start();
    const plate = box(0, 0, 0, 30, 20, 5);
    const hole = k.located(k.makeCylinder(3, 20), [1, 0, 0, 10, 0, 1, 0, 10, 0, 0, 1, -5]);
    const cut = k.cutWithHistory(plate, hole, [], HASH_BOUND).result;
    const face = k.getSubShapes(cut, 'face')[2] as ShapeHandle;
    // Shared, moved and turned-over sub-shapes, and a cut solid the adapter has seen before.
    const shape = k.makeCompound([
      cut,
      k.located(cut, [1, 0, 0, 50, 0, 1, 0, 0, 0, 0, 1, 0]),
      cut,
      k.reverseShape(face),
      box(5, 5, 5, 1, 1, 1),
    ]);
    adapter.addShape(cut);
    const ref = adapter.addShape(shape);
    for (const kind of ['solid', 'shell', 'face', 'wire', 'edge', 'vertex'] as const) {
      const walked = adapter.subShapes(ref).filter((s) => s.kind === kind);
      const listed = k.getSubShapes(shape, kind);
      expect(walked.length).toBe(listed.length);
      walked.forEach((s, i) => expect(k.isSame(adapter.handleOf(s.key), listed[i] as ShapeHandle)).toBe(true));
    }
  });

  /** Two boxes, one cut across the other: a boolean of two inputs. */
  function slotCut(bound: number): OperationHistory {
    const a = box(0, 0, 0, 30, 10, 10);
    const b = box(10, -1, 5, 5, 12, 6);
    const refs = [adapter.addShape(a), adapter.addShape(b)];
    const evolution = k.cutWithHistory(a, b, adapter.faceHashes(refs), bound);
    return adapter.history(evolution, [
      { shape: refs[0] as ShapeRef, use: 'target' },
      { shape: refs[1] as ShapeRef, use: 'tool' },
    ]);
  }

  /** A box with its top front edge rounded. */
  function roundedEdge(bound: number): OperationHistory {
    const shape = box(0, 0, 0, 10, 10, 10);
    const ref = adapter.addShape(shape);
    const edge = adapter.topology(ref).edges.find((e) => {
      const m = adapter.measures(e.edge).midpoint as Vec3;
      return m[2] === 10 && m[1] === 0;
    })?.edge as ShapeKey;
    const evolution = k.filletWithHistory(shape, [adapter.handleOf(edge)], 1, adapter.faceHashes([ref]), bound);
    const history = adapter.history(evolution, [{ shape: ref, use: 'target' }]);
    expect(history.facesFromEdge.get(edge)).toHaveLength(1);
    return history;
  }

  /** A square swept along a path with a corner. */
  function sweptSquare(bound: number): OperationHistory {
    const wire = (points: [number, number, number][], closed: boolean): ShapeHandle => {
      const ends = closed ? [...points, points[0] as [number, number, number]] : points;
      return k.makeWire(
        ends.slice(1).map((b, i) => {
          const a = ends[i] as [number, number, number];
          return k.makeLineEdge({ x: a[0], y: a[1], z: a[2] }, { x: b[0], y: b[1], z: b[2] });
        }),
      );
    };
    const section = wire(
      [
        [-1, -1, 0],
        [1, -1, 0],
        [1, 1, 0],
        [-1, 1, 0],
      ],
      true,
    );
    const path = wire(
      [
        [0, 0, 0],
        [0, 0, 10],
        [0, 10, 10],
      ],
      false,
    );
    const [sectionRef, pathRef] = [adapter.addShape(section), adapter.addShape(path)];
    const history = adapter.sweepHistory(k.sweepWithHistory(section, path, [], bound), sectionRef, undefined, pathRef);
    expect(history.spine).toHaveLength(8);
    expect(history.caps?.first).toHaveLength(1);
    return history;
  }

  /** A history with each key replaced by where its face or edge is, so two adapters' histories compare. */
  function located(history: OperationHistory): unknown {
    const at = (key: ShapeKey): string => {
      const m = adapter.measures(key);
      const point = m.centroid ?? m.midpoint ?? m.center;
      return JSON.stringify([...(point as Vec3), m.area ?? m.length].map((v) => Math.round((v as number) * 1e6)));
    };
    const list = (keys: readonly ShapeKey[]) => keys.map(at).sort();
    const map = (m: ReadonlyMap<ShapeKey, readonly ShapeKey[]>) =>
      [...m].map(([from, to]) => [at(from), list(to)] as const).sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const side = (h: OperationHistory['faces']) => ({
      kept: list(h.kept),
      modified: map(h.modified),
      deleted: list(h.deleted),
      added: list(h.added),
    });
    return {
      faces: side(history.faces),
      edges: side(history.edges),
      facesFromFace: map(history.facesFromFace),
      facesFromEdge: map(history.facesFromEdge),
      caps: history.caps && { first: list(history.caps.first), last: list(history.caps.last) },
      spine: history.spine?.map((pair) => [at(pair.path), at(pair.profile), list(pair.faces)]).sort(),
    };
  }

  it.each([
    ['a boolean', slotCut],
    ['a fillet', roundedEdge],
    ['a sweep', sweptSquare],
  ])('reads the history of %s with every hash shared as with every hash apart', (_, operation) => {
    start();
    const want = located(operation(HASH_BOUND));
    adapter.dispose();
    k.releaseAll();
    start(1);
    const history = operation(1);
    expectKeysExist(history);
    expectInputsPartitioned(history);
    expect(located(history)).toEqual(want);
  });

  it('matches inputs listed by role to the order the kernel read them in', () => {
    start();
    const a = box(0, 0, 0, 30, 10, 10);
    const b = box(10, -1, 5, 5, 12, 6);
    const refs = [adapter.addShape(a), adapter.addShape(b)] as [ShapeRef, ShapeRef];
    const read = (order: ShapeRef[]) =>
      adapter.history(
        k.cutWithHistory(a, b, adapter.faceHashes(refs), HASH_BOUND),
        order.map((shape) => ({ shape, use: 'target' as const })),
      );
    const want = located(read(refs));
    expect(located(read([refs[1], refs[0]]))).toEqual(want);
  });

  it('refuses a history read against other shapes than the kernel read', () => {
    start();
    const a = box(0, 0, 0, 30, 10, 10);
    const b = box(10, -1, 5, 5, 12, 6);
    const refs = [adapter.addShape(a), adapter.addShape(b), adapter.addShape(box(10, -1, 5, 5, 12, 6))];
    const evolution = k.cutWithHistory(a, b, adapter.faceHashes(refs), HASH_BOUND);
    const read = (inputs: (ShapeRef | undefined)[]) => () =>
      adapter.history(
        evolution,
        inputs.map((shape) => ({ shape: shape as ShapeRef, use: 'target' as const })),
      );
    expect(read([refs[0], refs[2]])).toThrow(expect.objectContaining({ code: 'malformed' }));
    expect(read([refs[0]])).toThrow(expect.objectContaining({ code: 'malformed' }));
    expect(read([refs[0], refs[1], refs[2]])).toThrow(expect.objectContaining({ code: 'malformed' }));
  });

  it('keeps one key for a sub-shape across shapes', () => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const a = adapter.addShape(shape);
    const b = adapter.addShape(shape);
    expect(adapter.topology(b).faces).toEqual(adapter.topology(a).faces);
    expect(adapter.topology(b).edges.map((e) => e.edge)).toEqual(adapter.topology(a).edges.map((e) => e.edge));
  });

  it('tells apart two placements of one shape, each read in its own place', () => {
    start();
    const shape = k.makeCylinder(3, 20);
    const placed = k.located(shape, [1, 0, 0, 40, 0, 1, 0, 0, 0, 0, 1, 0]);
    const a = adapter.addShape(shape);
    const b = adapter.addShape(placed);
    const keys = new Set(adapter.topology(a).faces);
    expect(adapter.topology(b).faces.filter((face) => keys.has(face))).toEqual([]);

    const wall = adapter.topology(b).faces.find((f) => adapter.measures(f).surface === 'cylinder') as ShapeKey;
    const surface = adapter.faceGeometry(wall).surface;
    if (surface.kind !== 'cylinder') throw new Error('kind');
    close(surface.origin, [40, 0, 0]);
    const rim = adapter.topology(b).edges.find((e) => e.form === 'normal')?.edge as ShapeKey;
    const curve = adapter.edgeGeometry(rim).curve;
    if (curve.kind !== 'circle') throw new Error('kind');
    close([curve.center[0], curve.center[1]], [40, 0]);
    expect((adapter.samplePoint(wall) as Vec3)[2]).toBeCloseTo(10, 9);
  });

  it('finds a sub-shape by handle, and refuses one from elsewhere', () => {
    start();
    const shape = box(0, 0, 0, 10, 20, 30);
    const ref = adapter.addShape(shape);
    const face = k.getSubShapes(shape, 'face')[0] as ShapeHandle;
    expect(adapter.handleOf(adapter.keyIn(ref, face))).toBeDefined();
    expect(k.isSame(adapter.handleOf(adapter.keyIn(ref, face)), face)).toBe(true);
    const other = k.getSubShapes(box(0, 0, 0, 1, 1, 1), 'face')[0] as ShapeHandle;
    expect(() => adapter.keyIn(ref, other)).toThrow(NamingAdapterError);
  });

  it('rejects keys and shapes it does not hold', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 1, 1, 1));
    expect(() => adapter.measures(99999)).toThrow(NamingAdapterError);
    expect(() => adapter.topology('nope')).toThrow(NamingAdapterError);
    expect(() => adapter.addShape(box(0, 0, 0, 1, 1, 1), ref)).toThrow(NamingAdapterError);
    const edge = adapter.topology(ref).edges[0]?.edge as ShapeKey;
    expect(() => adapter.faceGeometry(edge)).toThrow(NamingAdapterError);
  });

  it('releases everything it holds on dispose', () => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const before = k.shapeCount;
    const ref = adapter.addShape(shape);
    const face = adapter.topology(ref).faces[0] as ShapeKey;
    adapter.samplePoint(face);
    expect(k.shapeCount).toBeGreaterThan(before);
    adapter.dispose();
    expect(k.shapeCount).toBe(before);
  });
});

describe('a box', () => {
  it('has the topology of a box', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 10, 20, 30));
    const t = adapter.topology(ref);
    expect(t.faces).toHaveLength(6);
    expect(t.edges).toHaveLength(12);
    expect(t.vertices).toHaveLength(8);
    expect(t.solids).toHaveLength(1);
    expect(t.solids[0]?.faces).toHaveLength(6);
    for (const edge of t.edges) {
      expect(edge.form).toBe('normal');
      expect(edge.faces.map((f) => f.count)).toEqual([1, 1]);
      expect(edge.ends).toHaveLength(2);
    }
    for (const vertex of t.vertices) {
      expect(vertex.faces).toHaveLength(3);
      expect(vertex.edges).toHaveLength(3);
    }
  });

  it('measures faces, edges, vertices and the solid', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 10, 20, 30));
    const top = faceAt(ref, [5, 10, 30]);
    const m = adapter.measures(top);
    expect(m.area).toBeCloseTo(200, 9);
    expect(m.surface).toBe('plane');
    close(m.normal as Vec3, [0, 0, 1]);
    close((m.bbox as [Vec3, Vec3])[0], [0, 0, 30]);
    close((m.bbox as [Vec3, Vec3])[1], [10, 20, 30]);
    expect(m.vertices).toEqual([
      [0, 0, 30],
      [0, 20, 30],
      [10, 0, 30],
      [10, 20, 30],
    ]);

    const t = adapter.topology(ref);
    const edge = t.edges.find((e) => {
      const c = adapter.measures(e.edge).midpoint as Vec3;
      return c[0] === 10 && c[1] === 20;
    });
    const em = adapter.measures(edge?.edge as ShapeKey);
    expect(em.curve).toBe('line');
    expect(em.length).toBeCloseTo(30, 9);
    close(em.tangent as Vec3, [0, 0, 1]);
    close(em.quarter as Vec3, [10, 20, 7.5]);
    close(em.threeQuarter as Vec3, [10, 20, 22.5]);

    const vertex = t.vertices[0]?.vertex as ShapeKey;
    expect(adapter.measures(vertex).point).toHaveLength(3);
    expect(adapter.measures(t.solids[0]?.solid as ShapeKey).volume).toBeCloseTo(6000, 6);
  });

  it('measures every open edge from its smaller end', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 10, 20, 30));
    for (const edge of adapter.topology(ref).edges) {
      const m = adapter.measures(edge.edge);
      const t = m.tangent as Vec3;
      expect(t[0] + t[1] + t[2]).toBeCloseTo(1, 9);
    }
  });

  it('runs each loop with the face on the left of its outward normal', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 10, 20, 30));
    for (const face of adapter.topology(ref).faces) {
      const geometry = adapter.faceGeometry(face);
      expect(geometry.surface.kind).toBe('plane');
      expect(geometry.loops).toHaveLength(1);
      const loop = geometry.loops[0] ?? [];
      expect(loop).toHaveLength(4);
      const normal = (geometry.surface as { normal: Vec3 }).normal;
      const centroid = adapter.measures(face).centroid as Vec3;
      let previous: Vec3 | undefined;
      for (const use of loop) {
        const e = adapter.edgeGeometry(use.edge);
        const [from, to] = use.reversed ? [e.end, e.start] : [e.start, e.end];
        if (previous) close(from, previous);
        previous = to;
        const left = cross(normal, sub(to, from));
        expect(dot(left, sub(centroid, from))).toBeGreaterThan(0);
      }
      close(previous as Vec3, adapter.edgeGeometry(loop[0]?.edge as ShapeKey)[loop[0]?.reversed ? 'end' : 'start']);
    }
  });

  it('numbers sub-shapes in the 13.2 order', () => {
    start();
    const shape = box(0, 0, 0, 10, 20, 30);
    const ref = adapter.addShape(shape);
    const entries = adapter.subShapes(ref);
    // solid, shell, 6 faces, 6 wires, 12 edges, 8 vertices.
    expect(entries).toHaveLength(1 + 1 + 6 + 6 + 12 + 8);
    expect(entries[0]?.children).toEqual([1]);
    expect(entries[1]?.children).toEqual([2, 3, 4, 5, 6, 7]);
    for (let i = 2; i < 8; i++) expect(entries[i]?.children).toHaveLength(1);
    for (let i = 8; i < 14; i++) expect(entries[i]?.children).toHaveLength(4);
    for (let i = 14; i < 26; i++) expect(entries[i]?.children).toHaveLength(2);
    for (let i = 26; i < 34; i++) expect(entries[i]?.children).toHaveLength(0);

    // The kernel's own enumeration is TopExp::MapShapes, kind by kind.
    const hashes = entries.map((e) => k.hashCode(adapter.handleOf(e.key), HASH_BOUND));
    expect(hashes.slice(2, 8)).toEqual(k.subShapeHashes(shape, 'face', HASH_BOUND));
    expect(hashes.slice(8, 14)).toEqual(k.subShapeHashes(shape, 'wire', HASH_BOUND));
    expect(hashes.slice(14, 26)).toEqual(k.subShapeHashes(shape, 'edge', HASH_BOUND));
    expect(hashes.slice(26, 34)).toEqual(k.subShapeHashes(shape, 'vertex', HASH_BOUND));
  });

  it('samples the middle of a face, of an edge and of the solid', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 10, 20, 30));
    const t = adapter.topology(ref);
    expect(adapter.samplePoint(faceAt(ref, [5, 10, 30]))).toEqual([5, 10, 30]);
    const edge = t.edges[0]?.edge as ShapeKey;
    expect(adapter.samplePoint(edge)).toEqual(adapter.measures(edge).midpoint);
    expect(adapter.samplePoint(t.solids[0]?.solid as ShapeKey)).toEqual([5, 10, 15]);
    expect(adapter.samplePoint(t.vertices[0]?.vertex as ShapeKey)).toEqual(
      adapter.measures(t.vertices[0]?.vertex as ShapeKey).point,
    );
  });
});

describe("a body's sample point", () => {
  /** The 9.6 walk as one classification per point: the point the chunked walk must give too. */
  const perPoint = (solid: ShapeHandle): Vec3 | null => {
    const b = k.getBoundingBox(solid);
    const [low, high] = [
      [b.xmin, b.ymin, b.zmin],
      [b.xmax, b.ymax, b.zmax],
    ] as [Vec3, Vec3];
    const boundary = k.makeCompound(k.getSubShapes(solid, 'shell'));
    const diagonal = Math.hypot(high[0] - low[0], high[1] - low[1], high[2] - low[2]);
    return firstClearPoint(
      sampleSequence(3),
      ([a = 0, b2 = 0, c = 0]) => {
        const point: Vec3 = [
          low[0] + a * (high[0] - low[0]),
          low[1] + b2 * (high[1] - low[1]),
          low[2] + c * (high[2] - low[2]),
        ];
        if (!k.containsPoint(solid, { x: point[0], y: point[1], z: point[2] })) return null;
        const vertex = k.makeVertex(point[0], point[1], point[2]);
        return { point, clearance: k.distanceBetween(vertex, boundary) };
      },
      1e-6 * diagonal,
    );
  };

  /** A 100 × 70 × 60 box hollowed to 2 mm walls, open at the top: few points of its box lie in it. */
  const hollow = (): ShapeHandle => {
    const solid = k.makeBox(100, 70, 60);
    const top = k.getSubShapes(solid, 'face').find((f) => k.getSurfaceCenterOfMass(f).z > 59.9) as ShapeHandle;
    return k.shell(solid, [top], 2, 1e-3);
  };

  it(
    'is the point the walk gives classifying one point at a time, the chunks notwithstanding',
    { timeout: 300_000 },
    () => {
      start();
      for (const solid of [hollow(), k.makeSphere(15), box(0, 0, 0, 10, 20, 30), k.makeTorus(20, 3)]) {
        const ref = adapter.addShape(solid);
        const body = adapter.topology(ref).solids[0]?.solid as ShapeKey;
        expect(adapter.samplePoint(body)).toEqual(perPoint(adapter.handleOf(body)));
      }
    },
  );

  it('classifies a thin-walled body with one classifier per chunk, not one per point', () => {
    start();
    const ref = adapter.addShape(hollow());
    const body = adapter.topology(ref).solids[0]?.solid as ShapeKey;
    const [one, many] = [k.containsPoint.bind(k), k.containsPoints.bind(k)];
    let single = 0;
    let batches = 0;
    k.containsPoint = (...a) => (single++, one(...a));
    k.containsPoints = (...a) => (batches++, many(...a));
    try {
      expect(adapter.samplePoint(body)).not.toBeNull();
    } finally {
      [k.containsPoint, k.containsPoints] = [one, many];
    }
    expect(single).toBe(0);
    expect(batches).toBeLessThan(20);
  });
});

describe('surface kinds', () => {
  it('reads the kind its measures give, without integrating the face', () => {
    start();
    const shapes = [
      k.makeBox(1, 2, 3),
      k.makeCylinder(3, 20),
      k.makeCone(5, 0, 10),
      k.makeSphere(5),
      k.makeTorus(10, 2),
      k.makeEllipsoid(3, 4, 5),
    ];
    const kinds = new Set<string>();
    for (const shape of shapes) {
      for (const face of adapter.topology(adapter.addShape(shape)).faces) {
        const surface = adapter.measures(face).surface as string;
        const [area, centre] = [k.getSurfaceArea, k.getSurfaceCenterOfMass];
        k.getSurfaceArea = k.getSurfaceCenterOfMass = () => {
          throw new Error('integrated');
        };
        try {
          expect(adapter.surfaceKind(face)).toBe(surface);
        } finally {
          [k.getSurfaceArea, k.getSurfaceCenterOfMass] = [area, centre];
        }
        kinds.add(surface);
      }
    }
    expect([...kinds].sort()).toEqual(['cone', 'cylinder', 'freeform', 'plane', 'sphere', 'torus']);
  });
});

describe('plane normals', () => {
  it('reads the plane of a planar face, as its measures do, and none for a curved one', () => {
    start();
    const ref = adapter.addShape(k.makeCylinder(3, 20));
    for (const face of adapter.topology(ref).faces) {
      const m = adapter.measures(face);
      const normal = adapter.planeNormal(face);
      if (m.surface === 'plane') {
        expect(normal).not.toBeNull();
        close(normal as Vec3, m.normal as Vec3);
      } else expect(normal).toBeNull();
    }
    expect(adapter.topology(ref).faces.filter((f) => adapter.planeNormal(f) !== null)).toHaveLength(2);
  });
});

describe('seams and degenerate edges', () => {
  it('reports a cylinder: one seam, counted twice on the wall', () => {
    start();
    const ref = adapter.addShape(k.makeCylinder(3, 20));
    const t = adapter.topology(ref);
    expect(t.faces).toHaveLength(3);
    expect(t.edges).toHaveLength(3);
    expect(t.vertices).toHaveLength(2);
    const seam = t.edges.filter((e) => e.form === 'seam');
    expect(seam).toHaveLength(1);
    expect(seam[0]?.faces).toHaveLength(1);
    expect(seam[0]?.faces[0]?.count).toBe(2);
    for (const circle of t.edges.filter((e) => e.form === 'normal')) {
      expect(circle.ends).toHaveLength(1);
      expect(circle.faces).toHaveLength(2);
    }
    const wall = seam[0]?.faces[0]?.face as ShapeKey;
    const loop = adapter.faceGeometry(wall).loops[0] ?? [];
    expect(loop).toHaveLength(4);
    expect(
      loop
        .filter((use) => use.edge === seam[0]?.edge)
        .map((use) => use.reversed)
        .sort(),
    ).toEqual([false, true]);
  });

  it('reports a sphere: a seam and two degenerate poles', () => {
    start();
    const ref = adapter.addShape(k.makeSphere(5));
    const t = adapter.topology(ref);
    expect(t.faces).toHaveLength(1);
    expect(t.edges.map((e) => e.form).sort()).toEqual(['degenerate', 'degenerate', 'seam']);
    const poles = t.edges.filter((e) => e.form === 'degenerate');
    for (const pole of poles) {
      const g = adapter.edgeGeometry(pole.edge);
      expect(g.curve.kind).toBe('line');
      expect(g.start).toEqual(g.end);
      close([Math.abs(g.start[2])], [5]);
      expect(adapter.measures(pole.edge).length).toBe(0);
      expect(adapter.samplePoint(pole.edge)).toEqual(g.start);
    }
    expect(adapter.faceGeometry(t.faces[0] as ShapeKey).loops[0]).toHaveLength(4);
  });

  it('reports a cone: the apex is degenerate though the kernel calls it a circle', () => {
    start();
    const ref = adapter.addShape(k.makeCone(5, 0, 10));
    const t = adapter.topology(ref);
    const apex = t.edges.filter((e) => e.form === 'degenerate');
    expect(apex).toHaveLength(1);
    expect(k.curveType(adapter.handleOf(apex[0]?.edge as ShapeKey))).toBe('circle');
    close(adapter.edgeGeometry(apex[0]?.edge as ShapeKey).start, [0, 0, 10]);
    expect(t.edges.filter((e) => e.form === 'seam')).toHaveLength(1);
  });

  it('reports a torus: two seams on one vertex', () => {
    start();
    const ref = adapter.addShape(k.makeTorus(10, 2));
    const t = adapter.topology(ref);
    expect(t.edges.map((e) => e.form)).toEqual(['seam', 'seam']);
    expect(t.vertices).toHaveLength(1);
  });
});

describe('exact geometry', () => {
  it('reads circles, arcs and ellipses', () => {
    start();
    const ref = adapter.addShape(k.makeCircleEdge({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 1 }, 5));
    const circle = adapter.edgeGeometry(adapter.topology(ref).edges[0]?.edge as ShapeKey);
    expect(circle.closed).toBe(true);
    expect(circle.curve).toMatchObject({ kind: 'circle' });
    if (circle.curve.kind !== 'circle') throw new Error('kind');
    close(circle.curve.center, [1, 2, 3]);
    close(circle.curve.axis, [0, 0, 1]);
    expect(circle.curve.radius).toBeCloseTo(5, 9);

    const arcRef = adapter.addShape(k.makeCircleArc({ x: 7, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, 4, 1, 2));
    const arcKey = adapter.topology(arcRef).edges[0]?.edge as ShapeKey;
    const arc = adapter.edgeGeometry(arcKey);
    expect(arc.closed).toBe(false);
    if (arc.curve.kind !== 'circle') throw new Error('kind');
    close(arc.curve.center, [7, 0, 0]);
    expect(arc.curve.radius).toBeCloseTo(4, 9);
    expect(adapter.measures(arcKey).length).toBeCloseTo(4, 9);

    const ellipseRef = adapter.addShape(k.makeEllipseEdge({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 1 }, 5, 2));
    const ellipse = adapter.edgeGeometry(adapter.topology(ellipseRef).edges[0]?.edge as ShapeKey);
    if (ellipse.curve.kind !== 'ellipse') throw new Error('kind');
    close(ellipse.curve.center, [1, 2, 3]);
    close(ellipse.curve.major, [1, 0, 0]);
    close([...ellipse.curve.radii], [5, 2]);
  });

  it('reads a B-spline, with the shape location applied, and a Bezier as one', () => {
    start();
    const spline = k.interpolatePoints([
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 2, z: 0 },
      { x: 3, y: 0, z: 1 },
    ]);
    const moved = adapter.addShape(k.translate(spline, 100, 0, 0));
    const g = adapter.edgeGeometry(adapter.topology(moved).edges[0]?.edge as ShapeKey);
    if (g.curve.kind !== 'bspline') throw new Error('kind');
    expect(g.curve.degree).toBe(2);
    close(g.curve.poles[0] as Vec3, [100, 0, 0]);
    expect(g.curve.weights).toEqual(g.curve.poles.map(() => 1));
    expect(g.curve.first).toBe(0);
    expect(g.curve.last).toBeCloseTo(g.curve.knots[g.curve.knots.length - 1] as number, 9);

    const bezier = adapter.addShape(
      k.makeBezierEdge([
        { x: 0, y: 0, z: 0 },
        { x: 1, y: 2, z: 0 },
        { x: 3, y: 0, z: 0 },
      ]),
    );
    const key = adapter.topology(bezier).edges[0]?.edge as ShapeKey;
    expect(adapter.edgeGeometry(key).curve.kind).toBe('bspline');
    expect(adapter.measures(key).curve).toBe('freeform');
  });

  it('reads cylinders, cones, spheres and tori in a moved frame', () => {
    start();
    const shift = (s: ShapeHandle): ShapeHandle => k.translate(s, 10, 20, 30);
    const surfaceOf = (shape: ShapeHandle, kind: string) => {
      const ref = adapter.addShape(shift(shape));
      for (const face of adapter.topology(ref).faces) {
        const surface = adapter.faceGeometry(face).surface;
        if (surface.kind === kind) return { surface, face };
      }
      throw new Error(`no ${kind}`);
    };

    const cylinder = surfaceOf(k.makeCylinder(3, 20), 'cylinder').surface;
    if (cylinder.kind !== 'cylinder') throw new Error('kind');
    close(cylinder.origin, [10, 20, 30]);
    close(cylinder.axis, [0, 0, 1]);
    close([...cylinder.radii], [3]);

    const cone = surfaceOf(k.makeCone(5, 2, 6), 'cone').surface;
    if (cone.kind !== 'cone') throw new Error('kind');
    close(cone.origin, [10, 20, 30]);
    close(cone.axis, [0, 0, 1]);
    close([...cone.radii], [5]);
    expect(cone.halfAngle).toBeCloseTo((Math.atan2(-3, 6) * 180) / Math.PI, 9);

    const apexCone = surfaceOf(k.makeCone(0, 4, 8), 'cone').surface;
    if (apexCone.kind !== 'cone') throw new Error('kind');
    close([...apexCone.radii], [0]);
    expect(apexCone.halfAngle).toBeCloseTo((Math.atan2(4, 8) * 180) / Math.PI, 9);

    const sphere = surfaceOf(k.makeSphere(5), 'sphere').surface;
    if (sphere.kind !== 'sphere') throw new Error('kind');
    close(sphere.origin, [10, 20, 30]);
    close([...sphere.radii], [5]);

    const torus = surfaceOf(k.makeTorus(10, 2), 'torus');
    if (torus.surface.kind !== 'torus') throw new Error('kind');
    close(torus.surface.origin, [10, 20, 30]);
    close(torus.surface.axis, [0, 0, 1]);
    close([...torus.surface.radii], [10, 2]);
    close(adapter.measures(torus.face).axis as Vec3, [0, 0, 1]);
  });

  it('reads a mirrored cylinder, whose frame is left-handed', () => {
    start();
    const cylinder = k.makeCylinder(3, 10);
    const { history } = step([cylinder], (hashes, bound) =>
      k.mirrorWithHistory(cylinder, { x: 15, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, hashes, bound),
    );
    const wall = facesWhere(history.result, (c) => c[2] === 5)[0] as ShapeKey;
    const surface = adapter.faceGeometry(wall).surface;
    if (surface.kind !== 'cylinder') throw new Error('kind');
    close(surface.origin, [30, 0, 0]);
    close([...surface.radii], [3]);
  });

  it('refuses a free-form surface by name, and still measures it', () => {
    start();
    const pts = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) pts.push({ x: i, y: j, z: (i - 1.5) * (j - 1.5) });
    const ref = adapter.addShape(k.bsplineSurface(pts, 4, 4));
    const face = adapter.topology(ref).faces[0] as ShapeKey;
    expect(() => adapter.faceGeometry(face)).toThrow(expect.objectContaining({ code: 'unsupported' }));
    expect(() => adapter.faceGeometry(face)).toThrow(/No exact data for a surface of kind "bspline"/);
    expect(adapter.measures(face).surface).toBe('freeform');
    expect(adapter.samplePoint(face)).not.toBeNull();
  });
});

describe('a box with a cylinder cut through it', () => {
  function cut() {
    const target = box(0, 0, 0, 30, 30, 10);
    const tool = k.translate(k.makeCylinder(5, 20), 15, 15, -5);
    return step([target, tool], (hashes, bound) => k.cutWithHistory(target, tool, hashes, bound));
  }

  it('gives the top and bottom an inner loop and adds the bore', () => {
    start();
    const { history, refs } = cut();
    const t = adapter.topology(history.result);
    expect(t.faces).toHaveLength(7);
    expect(t.solids).toHaveLength(1);
    expect(t.edges.filter((e) => e.form === 'seam')).toHaveLength(1);

    const top = faceAt(history.result, [15, 15, 10]);
    const geometry = adapter.faceGeometry(top);
    expect(geometry.loops).toHaveLength(2);
    expect(geometry.loops[0]).toHaveLength(4);
    expect(geometry.loops[1]).toHaveLength(1);

    // The target's top became the holed top; its side walls were left alone.
    const inputTop = faceAt(refs[0] as ShapeRef, [15, 15, 10]);
    expect(history.faces.modified.get(inputTop)).toEqual([top]);
    expect(history.faces.kept).toHaveLength(4);
    expect(adapter.measures(top).area).toBeCloseTo(900 - Math.PI * 25, 6);

    // The cutter's wall became the bore, turned to face into the hole.
    const inputWall = faceAt(refs[1] as ShapeRef, [15, 15, 5]);
    const bore = history.faces.modified.get(inputWall);
    expect(bore).toHaveLength(1);
    expect(adapter.measures(bore?.[0] as ShapeKey).surface).toBe('cylinder');
    expect(adapter.side([15, 15, 5], bore?.[0] as ShapeKey, 'normal')).toBe(1);
    expect(adapter.side([0, 0, 5], bore?.[0] as ShapeKey, 'normal')).toBe(-1);
  });

  it('samples every face inside it, and never in the hole', () => {
    start();
    const { history } = cut();
    for (const face of adapter.topology(history.result).faces) expectSampleInside(face);
    // The centre of the holed top is the first try and it is in the hole.
    const top = faceAt(history.result, [15, 15, 10]);
    expect(adapter.samplePoint(top)).not.toEqual([15, 15, 10]);

    const solid = adapter.topology(history.result).solids[0]?.solid as ShapeKey;
    const p = adapter.samplePoint(solid) as Vec3;
    expect(Math.hypot(p[0] - 15, p[1] - 15)).toBeGreaterThan(5);
  });
});

describe('a fillet on four vertical edges', () => {
  function fillet() {
    const shape = box(0, 0, 0, 10, 10, 10);
    const ref = adapter.addShape(shape);
    const vertical = adapter
      .topology(ref)
      .edges.filter((e) => (adapter.measures(e.edge).midpoint as Vec3)[2] === 5)
      .map((e) => e.edge);
    expect(vertical).toHaveLength(4);
    const evolution = k.filletWithHistory(
      shape,
      vertical.map((e) => adapter.handleOf(e)),
      1,
      adapter.faceHashes([ref]),
      HASH_BOUND,
    );
    const history = adapter.history(evolution, [{ shape: ref, use: 'target' }]);
    expectKeysExist(history);
    expectInputsPartitioned(history);
    return { ref, vertical, history };
  }

  it('maps each edge to its blend and each face to its trimmed self', () => {
    start();
    const { vertical, history } = fillet();
    const t = adapter.topology(history.result);
    expect(t.faces).toHaveLength(10);
    expect(t.edges).toHaveLength(24);

    expect(history.faces.kept).toEqual([]);
    expect(history.faces.deleted).toEqual([]);
    expect(history.faces.added).toEqual([]);
    expect(history.faces.modified.size).toBe(6);
    for (const images of history.faces.modified.values()) expect(images).toHaveLength(1);

    expect([...history.facesFromEdge.keys()].sort()).toEqual([...vertical].sort());
    for (const [edge, blends] of history.facesFromEdge) {
      expect(blends).toHaveLength(1);
      const blend = blends[0] as ShapeKey;
      expect(adapter.measures(blend).surface).toBe('cylinder');
      close([adapter.measures(blend).area as number], [(Math.PI / 2) * 10]);
      const m = adapter.measures(edge).midpoint as Vec3;
      const axis = adapter.faceGeometry(blend).surface as { origin: Vec3 };
      // The blend's axis runs one radius in from the edge, on both sides.
      close([Math.abs(axis.origin[0] - m[0]), Math.abs(axis.origin[1] - m[1])], [1, 1]);
    }
    expect(history.edges.deleted.sort()).toEqual([...vertical].sort());
    expect(history.edges.modified.size).toBe(8);
  });

  it('samples every face inside it', () => {
    start();
    const { history } = fillet();
    for (const face of adapter.topology(history.result).faces) expectSampleInside(face);
  });
});

describe('corners', () => {
  it.each(['fillet', 'chamfer'])('finds no history for a %s corner: it is added', (kind) => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const ref = adapter.addShape(shape);
    const atCorner = adapter.topology(ref).edges.filter((e) => {
      const m = adapter.measures(e.edge).midpoint as Vec3;
      return [
        [5, 0, 10],
        [0, 5, 10],
        [0, 0, 5],
      ].some((p) => p[0] === m[0] && p[1] === m[1] && p[2] === m[2]);
    });
    expect(atCorner).toHaveLength(3);
    const edges = atCorner.map((e) => adapter.handleOf(e.edge));
    const hashes = adapter.faceHashes([ref]);
    const evolution =
      kind === 'fillet'
        ? k.filletWithHistory(shape, edges, 1, hashes, HASH_BOUND)
        : k.chamferWithHistory(shape, edges, 1, hashes, HASH_BOUND);
    const history = adapter.history(evolution, [{ shape: ref, use: 'target' }]);
    expectKeysExist(history);
    expect(history.facesFromEdge.size).toBe(3);
    expect(history.faces.added).toHaveLength(1);
    const corner = history.faces.added[0] as ShapeKey;
    const c = adapter.measures(corner).centroid as Vec3;
    expect(c[0]).toBeLessThan(1);
    expect(c[1]).toBeLessThan(1);
    expect(c[2]).toBeGreaterThan(9);
  });
});

describe('a shell', () => {
  it('keeps the outside, generates the inner walls and reports the rim as the removed face', () => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const ref = adapter.addShape(shape);
    const top = faceAt(ref, [5, 5, 10]);
    const evolution = k.shellWithHistory(
      shape,
      [adapter.handleOf(top)],
      1,
      1e-3,
      adapter.faceHashes([ref]),
      HASH_BOUND,
    );
    const history = adapter.history(evolution, [{ shape: ref, use: 'target' }]);
    expectKeysExist(history);
    expectInputsPartitioned(history);

    const t = adapter.topology(history.result);
    expect(t.faces).toHaveLength(11);
    expect(history.faces.kept).toHaveLength(5);
    expect(history.faces.added).toEqual([]);

    const rim = history.faces.modified.get(top);
    expect(rim).toHaveLength(1);
    expect(history.faces.modified.size).toBe(1);
    expect(adapter.measures(rim?.[0] as ShapeKey).area).toBeCloseTo(100 - 64, 6);

    expect(history.facesFromFace.size).toBe(5);
    for (const [outer, inner] of history.facesFromFace) {
      expect(history.faces.kept).toContain(outer);
      expect(inner).toHaveLength(1);
      const normal = adapter.measures(outer).normal as Vec3;
      close(
        adapter.measures(inner[0] as ShapeKey).normal as Vec3,
        normal.map((v) => -v + 0),
      );
    }
    for (const face of t.faces) expectSampleInside(face);
  });
});

describe('a translate and a rotate', () => {
  it('carries every face and edge one to one through both', () => {
    start();
    const shape = box(0, 0, 0, 10, 20, 30);
    const moved = step([shape], (hashes, bound) => k.translateWithHistory(shape, 5, 0, 0, hashes, bound));
    const input = moved.refs[0] as ShapeRef;
    expect(moved.history.faces.kept).toEqual([]);
    expect(moved.history.faces.modified.size).toBe(6);
    expect(moved.history.edges.modified.size).toBe(12);
    expect(moved.history.faces.added).toEqual([]);
    expect(moved.history.edges.added).toEqual([]);

    const top = faceAt(input, [5, 10, 30]);
    const carried = moved.history.faces.modified.get(top)?.[0] as ShapeKey;
    close(adapter.measures(carried).centroid as Vec3, [10, 10, 30]);

    const axis = { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } };
    const shapeAfter = adapter.handleOf(adapter.topology(moved.history.result).solids[0]?.solid as ShapeKey);
    const evolution = k.rotateWithHistory(
      shapeAfter,
      axis,
      Math.PI / 2,
      adapter.faceHashes([moved.history.result]),
      HASH_BOUND,
    );
    const turned = adapter.history(evolution, [{ shape: moved.history.result, use: 'target' }]);
    expectKeysExist(turned);
    expect(turned.faces.modified.size).toBe(6);
    expect(turned.edges.modified.size).toBe(12);
    const after = turned.faces.modified.get(carried)?.[0] as ShapeKey;
    close(adapter.measures(after).centroid as Vec3, [-10, 10, 30]);
    close(adapter.measures(after).normal as Vec3, [0, 0, 1]);
  });
});

describe('a mirror', () => {
  it('pairs faces and edges and keeps normals outward', () => {
    start();
    const shape = box(0, 0, 0, 10, 20, 30);
    const { history, refs } = step([shape], (hashes, bound) =>
      k.mirrorWithHistory(shape, { x: 15, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, hashes, bound),
    );
    expect(history.faces.modified.size).toBe(6);
    expect(history.edges.modified.size).toBe(12);
    const right = faceAt(refs[0] as ShapeRef, [10, 10, 15]);
    const image = history.faces.modified.get(right)?.[0] as ShapeKey;
    close(adapter.measures(image).centroid as Vec3, [20, 10, 15]);
    close(adapter.measures(image).normal as Vec3, [-1, 0, 0]);
    expect(adapter.side([25, 10, 15], image, 'normal')).toBe(-1);
    expect(adapter.side([15, 10, 15], image, 'normal')).toBe(1);

    // A mirrored loop still runs with the face on its left.
    const geometry = adapter.faceGeometry(image);
    const loop = geometry.loops[0] ?? [];
    const e = adapter.edgeGeometry(loop[0]?.edge as ShapeKey);
    const [from, to] = loop[0]?.reversed ? [e.end, e.start] : [e.start, e.end];
    const left = cross(adapter.measures(image).normal as Vec3, sub(to, from));
    expect(dot(left, sub(adapter.measures(image).centroid as Vec3, from))).toBeGreaterThan(0);
  });
});

describe('a fuse of two touching boxes', () => {
  it('leaves coplanar faces apart and drops the shared wall', () => {
    start();
    const a = box(0, 0, 0, 10, 10, 10);
    const b = box(10, 0, 0, 10, 10, 10);
    const { history, refs } = step([a, b], (hashes, bound) => k.fuseWithHistory(a, b, hashes, bound));
    const t = adapter.topology(history.result);
    expect(t.solids).toHaveLength(1);
    expect(t.faces).toHaveLength(10);
    expect(history.faces.deleted.sort()).toEqual(
      [faceAt(refs[0] as ShapeRef, [10, 5, 5]), faceAt(refs[1] as ShapeRef, [10, 5, 5])].sort(),
    );
    // Faces of both inputs live on, each with its own image.
    expect(history.faces.kept.length + history.faces.modified.size).toBe(10);
    expect(history.faces.added).toEqual([]);
  });

  it('with a simplifying tolerance merges both inputs into one result face', () => {
    start();
    const a = box(0, 0, 0, 10, 10, 10);
    const b = box(10, 0, 0, 10, 10, 10);
    const { history, refs } = step([a, b], (hashes, bound) =>
      k.booleanOp(BooleanOp.Fuse, [a], [b], {
        simplifyAngularTolerance: 1e-6,
        inputFaceHashes: hashes,
        hashUpperBound: bound,
      }),
    );
    expect(adapter.topology(history.result).faces).toHaveLength(6);
    const topA = faceAt(refs[0] as ShapeRef, [5, 5, 10]);
    const topB = faceAt(refs[1] as ShapeRef, [15, 5, 10]);
    const images = history.faces.modified.get(topA);
    expect(images).toHaveLength(1);
    expect(history.faces.modified.get(topB)).toEqual(images);
    close(adapter.measures(images?.[0] as ShapeKey).centroid as Vec3, [10, 5, 10]);
  });
});

describe('cut pieces', () => {
  function slot() {
    const target = box(0, 0, 0, 30, 10, 10);
    const tool = box(10, -1, 5, 5, 12, 6);
    const cut = step([target, tool], (hashes, bound) => k.cutWithHistory(target, tool, hashes, bound));
    // The builder is done with its shapes: the tool's solid is gone before pieces are signed against it.
    k.release(target);
    k.release(tool);
    return cut;
  }

  it('splits the top into two pieces of one input face', () => {
    start();
    const { history, refs } = slot();
    const top = faceAt(refs[0] as ShapeRef, [15, 5, 10]);
    const pieces = history.faces.modified.get(top);
    expect(pieces).toHaveLength(2);
    const centers = (pieces as readonly ShapeKey[])
      .map((p) => (adapter.measures(p).centroid as Vec3)[0])
      .sort((x, y) => x - y);
    close(centers, [5, 22.5]);
  });

  it('tells the left and right pieces apart with the normal test, not the solid test', () => {
    start();
    const { history, refs } = slot();
    const tool = refs[1] as ShapeRef;
    const left = faceAt(tool, [10, 5, 8]);
    const right = faceAt(tool, [15, 5, 8]);
    const pieces = history.faces.modified.get(faceAt(refs[0] as ShapeRef, [15, 5, 10])) as readonly ShapeKey[];
    const leftPiece = pieces.find((p) => (adapter.measures(p).centroid as Vec3)[0] < 10) as ShapeKey;
    const rightPiece = pieces.find((p) => (adapter.measures(p).centroid as Vec3)[0] > 15) as ShapeKey;

    const leftPoint = adapter.samplePoint(leftPiece) as Vec3;
    const rightPoint = adapter.samplePoint(rightPiece) as Vec3;
    expect([adapter.side(leftPoint, left, 'normal'), adapter.side(leftPoint, right, 'normal')]).toEqual([1, -1]);
    expect([adapter.side(rightPoint, left, 'normal'), adapter.side(rightPoint, right, 'normal')]).toEqual([-1, 1]);

    expect([adapter.side(leftPoint, left, 'solid'), adapter.side(rightPoint, left, 'solid')]).toEqual([1, 1]);
  });

  it('gives every piece of a round cutter the same sign', () => {
    start();
    const target = box(0, 0, 0, 30, 4, 10);
    const tool = k.translate(k.makeCylinder(5, 20), 15, 2, -5);
    const { history, refs } = step([target, tool], (hashes, bound) => k.cutWithHistory(target, tool, hashes, bound));
    expect(adapter.topology(history.result).solids).toHaveLength(2);
    const wall = adapter
      .topology(refs[1] as ShapeRef)
      .faces.find((f) => adapter.measures(f).surface === 'cylinder') as ShapeKey;
    expect([adapter.side([5, 2, 10], wall, 'normal'), adapter.side([25, 2, 10], wall, 'normal')]).toEqual([1, 1]);
  });
});

describe('a body in two solids', () => {
  it('reports each solid, samples each one and the whole, and classifies against the right one', () => {
    start();
    const target = box(0, 0, 0, 30, 10, 10);
    const tool = box(10, -1, -1, 5, 12, 12);
    const { history } = step([target, tool], (hashes, bound) => k.cutWithHistory(target, tool, hashes, bound));
    const t = adapter.topology(history.result);
    expect(t.solids).toHaveLength(2);
    expect(t.solids.map((s) => s.faces.length)).toEqual([6, 6]);
    expect(new Set(t.solids.flatMap((s) => s.faces)).size).toBe(12);

    const samples = t.solids.map((s) => adapter.samplePoint(s.solid) as Vec3);
    expect(samples.map((p) => p[0]).sort((a, b) => a - b)).toEqual([5, 22.5]);

    // The root is a compound: a body made of both.
    const root = adapter.subShapes(history.result)[0]?.key as ShapeKey;
    expect(adapter.measures(root).volume).toBeCloseTo(2500, 6);
    expect(adapter.samplePoint(root)).toEqual([7.5, 5, 5]);

    // 13.2's order holds through a compound: the kernel's enumeration is TopExp::MapShapes.
    const entries = adapter.subShapes(history.result);
    expect(entries[0]?.children).toEqual([1, 2]);
    const hashes = entries.map((e) => k.hashCode(adapter.handleOf(e.key), HASH_BOUND));
    const ownHash = k.hashCode(adapter.handleOf(root), HASH_BOUND);
    const kinds = ['solid', 'shell', 'face', 'wire', 'edge', 'vertex'] as const;
    expect(hashes).toEqual([
      ownHash,
      ...kinds.flatMap((kind) => k.subShapeHashes(evolutionResult(history), kind, HASH_BOUND)),
    ]);

    const left = t.solids.find((s) => adapter.samplePoint(s.solid)?.[0] === 5);
    const face = left?.faces[0] as ShapeKey;
    expect(adapter.side([5, 5, 5], face, 'solid')).toBe(-1);
    expect(adapter.side([22.5, 5, 5], face, 'solid')).toBe(1);
  });

  it('samples past the void of a hollow solid', () => {
    start();
    const shape = box(0, 0, 0, 10, 10, 10);
    const ref = adapter.addShape(shape);
    const top = faceAt(ref, [5, 5, 10]);
    const evolution = k.shellWithHistory(
      shape,
      [adapter.handleOf(top)],
      1,
      1e-3,
      adapter.faceHashes([ref]),
      HASH_BOUND,
    );
    const history = adapter.history(evolution, [{ shape: ref, use: 'target' }]);
    const solid = adapter.topology(history.result).solids[0]?.solid as ShapeKey;
    const p = adapter.samplePoint(solid) as Vec3;
    const inVoid = p[0] > 1 && p[0] < 9 && p[1] > 1 && p[1] < 9 && p[2] > 1;
    expect(inVoid).toBe(false);
    expect(k.containsPoint(adapter.handleOf(solid), { x: p[0], y: p[1], z: p[2] })).toBe(true);
  });
});

describe('a curved face with a hole', () => {
  it('puts the seam loop first and the hole second', () => {
    start();
    const round = k.makeCylinder(10, 40);
    const tool = k.translate(box(-2, -2, -2, 4, 4, 4), -10, 0, 20);
    const { history } = step([round, tool], (hashes, bound) => k.cutWithHistory(round, tool, hashes, bound));
    const t = adapter.topology(history.result);
    const wall = t.faces.find((f) => adapter.measures(f).surface === 'cylinder') as ShapeKey;
    const seam = t.edges.find((e) => e.form === 'seam')?.edge;
    const loops = adapter.faceGeometry(wall).loops;
    expect(loops).toHaveLength(2);
    expect(loops[0]?.some((use) => use.edge === seam)).toBe(true);
    expect(loops[1]?.some((use) => use.edge === seam)).toBe(false);
    expectSampleInside(wall);
  });
});

describe('side', () => {
  it('is 0 for a point in the face or in its surface beyond the trim', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 10, 10, 10));
    const top = faceAt(ref, [5, 5, 10]);
    expect(adapter.side([5, 5, 10], top, 'normal')).toBe(0);
    expect(adapter.side([50, 5, 10], top, 'normal')).toBe(0);
  });

  it('uses the closest point of the trimmed face, not of its surface', () => {
    start();
    const ref = adapter.addShape(k.makeCylinder(3, 20));
    const wall = facesWhere(ref, (c) => c[2] === 10 && Math.hypot(c[0], c[1]) < 3)[0] as ShapeKey;
    // Beyond the wall's end the closest point is on the rim.
    expect(adapter.side([10, 0, 30], wall, 'normal')).toBe(1);
    expect(adapter.side([1, 0, 30], wall, 'normal')).toBe(-1);
  });

  it('answers past a face whose parameters do not start at the seam', () => {
    start();
    const quarter = box(0, 0, 0, 10, 10, 20);
    const round = k.makeCylinder(5, 20);
    const { history } = step([round, quarter], (hashes, bound) =>
      k.intersectWithHistory(round, quarter, hashes, bound),
    );
    const wall = adapter
      .topology(history.result)
      .faces.find((f) => adapter.measures(f).surface === 'cylinder') as ShapeKey;
    const bounds = k.uvBounds(adapter.handleOf(wall));
    expect(bounds.uMax - bounds.uMin).toBeCloseTo(Math.PI / 2, 6);
    expect(adapter.side([6, 6, 10], wall, 'normal')).toBe(1);
    expect(adapter.side([1, 1, 10], wall, 'normal')).toBe(-1);
  });

  it('is 0 for a point in the tangent plane where the face ends, beside its edge', () => {
    start();
    const quarter = box(0, 0, 0, 10, 10, 20);
    const round = k.makeCylinder(5, 20);
    const { history } = step([round, quarter], (hashes, bound) =>
      k.intersectWithHistory(round, quarter, hashes, bound),
    );
    const wall = adapter
      .topology(history.result)
      .faces.find((f) => adapter.measures(f).surface === 'cylinder') as ShapeKey;
    // The closest point is on the straight edge at (5, 0), where the wall's tangent plane is x = 5.
    expect(adapter.side([5, -10, 10], wall, 'normal')).toBe(0);
    expect(adapter.side([5, -10, 30], wall, 'normal')).toBe(0);
    expect(adapter.side([6, -10, 10], wall, 'normal')).toBe(1);
    expect(adapter.side([4, -10, 10], wall, 'normal')).toBe(-1);
  });

  it('classifies against the solid, and gives a boundary point 0', () => {
    start();
    const ref = adapter.addShape(box(0, 0, 0, 10, 10, 10));
    const top = faceAt(ref, [5, 5, 10]);
    expect(adapter.side([5, 5, 5], top, 'solid')).toBe(-1);
    expect(adapter.side([5, 5, 11], top, 'solid')).toBe(1);
    expect(adapter.side([5, 5, 10], top, 'solid')).toBe(0);
    expect(adapter.side([0, 5, 5], top, 'solid')).toBe(0);
  });

  it('gives a sign right over a sphere pole', () => {
    start();
    const ref = adapter.addShape(k.makeSphere(5));
    const face = adapter.topology(ref).faces[0] as ShapeKey;
    expect(adapter.side([0, 0, 10], face, 'normal')).toBe(1);
    expect(adapter.side([0, 0, 2], face, 'normal')).toBe(-1);
    expect(adapter.side([10, 0, 0], face, 'normal')).toBe(1);
    expect(adapter.side([2, 0, 0], face, 'normal')).toBe(-1);
  });

  it('needs a solid for the solid test', () => {
    start();
    const lone = k.getSubShapes(box(0, 0, 0, 10, 10, 10), 'face')[0] as ShapeHandle;
    const ref = adapter.addShape(lone);
    const face = adapter.topology(ref).faces[0] as ShapeKey;
    expect(() => adapter.side([1, 1, 1], face, 'solid')).toThrow(NamingAdapterError);
  });
});

describe('a face that turns over', () => {
  it('gives a cutter floor left in a pocket a key of its own, so each side keeps its outward normal', () => {
    start();
    const target = box(0, 0, 0, 30, 30, 10);
    const tool = box(10, 10, 5, 10, 10, 10);
    const { history, refs } = step([target, tool], (hashes, bound) => k.cutWithHistory(target, tool, hashes, bound));

    const toolFloor = faceAt(refs[1] as ShapeRef, [15, 15, 5]);
    expect(history.faces.kept).not.toContain(toolFloor);
    const images = history.faces.modified.get(toolFloor) as readonly ShapeKey[];
    expect(images).toHaveLength(1);
    const pocketFloor = images[0] as ShapeKey;
    expect(pocketFloor).not.toBe(toolFloor);
    expect(k.isSame(adapter.handleOf(pocketFloor), adapter.handleOf(toolFloor))).toBe(true);

    close(adapter.measures(toolFloor).normal as Vec3, [0, 0, -1]);
    close(adapter.measures(pocketFloor).normal as Vec3, [0, 0, 1]);
    expect(adapter.side([15, 15, 8], toolFloor, 'normal')).toBe(-1);
    expect(adapter.side([15, 15, 8], pocketFloor, 'normal')).toBe(1);
  });
});

describe('a sweep', () => {
  const profile = (): ShapeHandle => {
    const rect = k.makeRectangle(2, 2);
    return k.isFace(rect) ? rect : k.makeFace(rect);
  };
  const extruded = (face: ShapeHandle, ref: string, z: number) =>
    adapter.sweepHistory(k.extrudeWithHistory(face, 0, 0, z, adapter.faceHashes([ref]), adapter.hashBound), ref);
  const revolved = (face: ShapeHandle, ref: string, axis: Parameters<OcctKernel['revolve']>[1], angle: number) =>
    adapter.sweepHistory(k.revolveWithHistory(face, axis, angle, adapter.faceHashes([ref]), adapter.hashBound), ref);

  it("reports an extrude's caps and walls", () => {
    start();
    const face = profile();
    const ref = adapter.addShape(face);
    const history = extruded(face, ref, 5);
    const t = adapter.topology(history.result);
    expect(t.faces).toHaveLength(6);

    const edges = adapter.topology(ref).edges.map((e) => e.edge);
    expect(history.edges.kept.sort()).toEqual([...edges].sort());
    expect(history.facesFromEdge.size).toBe(4);
    for (const edge of edges) {
      const walls = history.facesFromEdge.get(edge) as readonly ShapeKey[];
      expect(walls).toHaveLength(1);
      expect(adapter.measures(walls[0] as ShapeKey).area).toBeCloseTo(10, 9);
      // The wall stands on its profile edge.
      const m = adapter.measures(edge).midpoint as Vec3;
      const c = adapter.measures(walls[0] as ShapeKey).centroid as Vec3;
      close([m[0], m[1]], [c[0], c[1]]);
    }
    expect(history.caps?.first).toHaveLength(1);
    expect(history.caps?.last).toHaveLength(1);
    expect((adapter.measures(history.caps?.first[0] as ShapeKey).centroid as Vec3)[2]).toBeCloseTo(0, 9);
    expect((adapter.measures(history.caps?.last[0] as ShapeKey).centroid as Vec3)[2]).toBeCloseTo(5, 9);
    // The start cap faces away from the extrusion, so it is the profile turned over.
    close(adapter.measures(history.caps?.first[0] as ShapeKey).normal as Vec3, [0, 0, -1]);
    expect(history.faces.added).toEqual([]);
  });

  it("reports a partial revolve's caps and walls", () => {
    start();
    const face = k.translate(profile(), 10, 0, 0);
    const ref = adapter.addShape(face);
    const axis = { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };
    const history = revolved(face, ref, axis, 1);
    expect(adapter.topology(history.result).faces).toHaveLength(6);
    expect(history.facesFromEdge.size).toBe(4);
    expect(history.caps?.last).toHaveLength(1);
  });

  it('leaves a profile edge on the axis without a wall, between the two caps', () => {
    start();
    const corners = [
      [0, 0],
      [10, 0],
      [10, 5],
      [0, 5],
    ].map(([x, y]) => ({ x: x as number, y: y as number, z: 0 }));
    const face = k.makeFace(k.makeWire(corners.map((p, i) => k.makeLineEdge(p, corners[(i + 1) % 4] as typeof p))));
    const ref = adapter.addShape(face);
    const axis = { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };
    const onAxis = adapter
      .topology(ref)
      .edges.map((e) => e.edge)
      .filter((e) => Math.abs((adapter.samplePoint(e) as Vec3)[0]) < 1e-9);
    expect(onAxis).toHaveLength(1);
    const history = revolved(face, ref, axis, 1);
    expect(adapter.topology(history.result).faces).toHaveLength(5);
    expect(history.facesFromEdge.get(onAxis[0] as ShapeKey) ?? []).toEqual([]);
    expect(history.caps?.last).toHaveLength(1);
    close([adapter.measures(history.caps?.last[0] as ShapeKey).area as number], [50]);
  });

  it('takes a holed circular profile: one wall per edge', () => {
    start();
    const outer = k.makeWire([k.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 10)]);
    const inner = k.makeWire([k.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 4)]);
    const face = k.addHolesInFace(k.makeFace(outer), [inner]);
    const ref = adapter.addShape(face);
    const history = extruded(face, ref, 5);
    expect(adapter.topology(history.result).faces).toHaveLength(4);
    expect(history.facesFromEdge.size).toBe(2);
    const areas = [...history.facesFromEdge.values()]
      .flat()
      .map((w) => adapter.measures(w).area as number)
      .sort((a, b) => a - b);
    close(areas, [2 * Math.PI * 4 * 5, 2 * Math.PI * 10 * 5], 6);
    expect(history.caps?.last).toHaveLength(1);
  });

  it('centres a face with an off-centre hole on its outer loop, the hole filled', () => {
    start();
    const outer = k.makeWire([k.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 10)]);
    const inner = k.makeWire([k.makeCircleEdge({ x: 3, y: 2, z: 0 }, { x: 0, y: 0, z: 1 }, 4)]);
    const face = k.addHolesInFace(k.makeFace(outer), [inner]);
    const [key] = adapter.topology(adapter.addShape(face)).faces as ShapeKey[];
    // The holed area's centre lies away from the hole; the outer loop's is the disc's.
    const holed = adapter.measures(key as ShapeKey).centroid as readonly number[];
    expect(Math.hypot(holed[0] as number, holed[1] as number)).toBeGreaterThan(0.5);
    close([...adapter.outerCentroid(key as ShapeKey)], [0, 0, 0], 9);
  });

  it('reports every wall of a full revolve, flat ones included, and no caps', () => {
    start();
    const face = k.translate(profile(), 10, 0, 0);
    const ref = adapter.addShape(face);
    const axis = { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 1, z: 0 } };
    const history = revolved(face, ref, axis, 2 * Math.PI);
    expect(history.caps).toEqual({ first: [], last: [] });
    expect(history.faces.added).toEqual([]);
    const walls = [...history.facesFromEdge.values()].flat();
    expect(walls).toHaveLength(4);
    expect([...walls].sort()).toEqual([...adapter.topology(history.result).faces].sort());
  });
});

describe('retain', () => {
  it('forgets the shapes turned down and releases the sub-shapes only they held', () => {
    const a = start();
    const first = a.addShape(box(0, 0, 0, 10, 10, 10), 'first');
    const second = a.addShape(box(20, 0, 0, 10, 10, 10), 'second');
    const kept = a.topology(first).faces;
    const before = k.shapeCount;
    // A box: its solid, shell, 6 faces, 6 wires, 12 edges and 8 vertices.
    expect(a.retain((ref) => ref === first)).toEqual({ shapes: 1, keys: 34 });
    expect(a.holds(first)).toBe(true);
    expect(a.holds(second)).toBe(false);
    // The kept box keeps its keys and handles; the other box's sub-shapes are released.
    expect(a.topology(first).faces).toEqual(kept);
    expect(a.measures(kept[0] as ShapeKey).area).toBeCloseTo(100);
    expect(k.shapeCount).toBe(before - 34);
  });

  it('keeps a sub-shape another kept shape still holds', () => {
    const a = start();
    const solid = box(0, 0, 0, 10, 10, 10);
    const whole = a.addShape(solid, 'whole');
    const inner = a.addShape(k.makeCompound([solid]), 'again');
    // The compound holds the solid's entries, and one of its own.
    expect(a.subShapes(inner).length).toBe(a.subShapes(whole).length + 1);
    expect(a.retain((ref) => ref === inner)).toEqual({ shapes: 1, keys: 0 });
    expect(a.topology(inner).faces).toHaveLength(6);
  });

  it('numbers an unnamed shape past every name it gave, after forgetting some', () => {
    const a = start();
    const one = a.addShape(box(0, 0, 0, 1, 1, 1));
    a.addShape(box(2, 0, 0, 1, 1, 1));
    a.retain((ref) => ref !== one);
    expect(() => a.addShape(box(4, 0, 0, 1, 1, 1))).not.toThrow();
  });
});

describe('the normal side of a point', () => {
  const CONFUSION = 1e-7;
  const xyz = (p: Vec3) => ({ x: p[0], y: p[1], z: p[2] });
  const toVec = (p: { x: number; y: number; z: number }): Vec3 => [p.x, p.y, p.z];
  const unlessRefused = <T>(project: () => T): T | undefined => {
    try {
      return project();
    } catch (e) {
      if (e instanceof OcctError) return undefined;
      throw e;
    }
  };
  const wrap = (value: number, min: number, max: number): number => {
    let w = value;
    while (w < min - CONFUSION) w += 2 * Math.PI;
    while (w > max + CONFUSION) w -= 2 * Math.PI;
    return w;
  };

  /** 9.6 taken at every candidate closest point of the face, none left out: the side the adapter must give. */
  const everyCandidate = (point: Vec3, face: ShapeHandle): 1 | -1 | 0 | null => {
    const foot = unlessRefused(() => toVec(k.projectPointOnFace(face, xyz(point))));
    if (foot && distance(point, foot) <= CONFUSION) return 0;
    const type = k.surfaceType(face);
    const onFace = (q: Vec3): boolean => {
      const { uMin, uMax, vMin, vMax } = k.uvBounds(face);
      const uv = unlessRefused(() => k.uvFromPoint(face, xyz(q)));
      if (!uv) return false;
      const u = ['cylinder', 'cone', 'sphere', 'torus'].includes(type) ? wrap(uv.u, uMin, uMax) : uv.u;
      const v = type === 'torus' ? wrap(uv.v, vMin, vMax) : uv.v;
      return k.classifyPointOnFace(face, u, v) !== 'out';
    };
    const candidates: Vec3[] = [];
    if (foot && onFace(foot)) candidates.push(foot);
    for (const edge of k.getSubShapes(face, 'edge')) {
      if (k.curveLength(edge) <= CONFUSION) continue;
      const on = unlessRefused(() => toVec(k.projectPointOnEdge(edge, xyz(point)).point));
      if (on) candidates.push(on);
    }
    for (const vertex of k.getSubShapes(face, 'vertex')) candidates.push(toVec(k.vertexPosition(vertex)));
    const nearest = Math.min(...candidates.map((q) => distance(point, q)));
    const vertex = k.makeVertex(...point);
    if (nearest > k.distanceBetween(vertex, face) + CONFUSION) return null;
    return agreedSign(
      candidates
        .filter((q) => distance(point, q) <= nearest + CONFUSION)
        .map((q) => {
          const normal = unlessRefused(() => {
            const { u, v } = k.uvFromPoint(face, xyz(q));
            return toVec(k.surfaceNormal(face, u, v));
          });
          if (!normal) return 0;
          const side = dot(sub(point, q), normal);
          return side > 0 ? 1 : side < 0 ? -1 : 0;
        }),
    );
  };

  /** A slab whose side is a B-spline swept straight, as an extruded text glyph's is. */
  const glyph = (): ShapeHandle => {
    const curve = k.interpolatePoints([
      { x: 10, y: 0, z: 0 },
      { x: 6, y: 4, z: 0 },
      { x: 2, y: 1, z: 0 },
      { x: 0, y: 0, z: 0 },
    ]);
    return k.extrude(
      k.makeFace(k.makeWire([curve, k.makeLineEdge({ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 })])),
      0,
      0,
      0.6,
    );
  };

  it.each([
    ['a box', () => box(0, 0, 0, 10, 20, 30)],
    ['a cylinder', () => k.makeCylinder(5, 10)],
    ['a cone', () => k.makeCone(5, 2, 10)],
    ['a sphere', () => k.makeSphere(7)],
    ['a torus', () => k.makeTorus(20, 3)],
    ['an extruded spline', glyph],
    ['a box with a bore', () => k.cut(box(-10, -10, 0, 20, 20, 10), k.makeCylinder(4, 10))],
  ])('of every face of %s is the one every candidate closest point gives', { timeout: 120_000 }, (_, make) => {
    start();
    const solid = make();
    const ref = adapter.addShape(solid);
    const b = k.getBoundingBox(solid);
    const steps = [-0.7, -0.05, 0.13, 0.5, 0.91, 1.3];
    const points = steps.flatMap((a) =>
      steps.flatMap((c) =>
        steps.map((e): Vec3 => [
          b.xmin + a * (b.xmax - b.xmin),
          b.ymin + c * (b.ymax - b.ymin),
          b.zmin + e * (b.zmax - b.zmin),
        ]),
      ),
    );
    let signs = 0;
    for (const face of adapter.topology(ref).faces) {
      const handle = adapter.handleOf(face);
      for (const point of points) {
        const side = adapter.side(point, face, 'normal');
        expect([point, side]).toEqual([point, everyCandidate(point, handle)]);
        if (side === 1 || side === -1) signs++;
      }
    }
    expect(signs).toBeGreaterThan(0);
  });
});

describe('volumes', () => {
  /** Runs `body` counting the kernel's volume measures. */
  const counting = (body: () => void): number => {
    let n = 0;
    const own = k.getVolume.bind(k);
    k.getVolume = (h: ShapeHandle) => (n++, own(h));
    try {
      body();
    } finally {
      k.getVolume = own;
    }
    return n;
  };

  it('measures a body once, however often it is asked for', () => {
    const a = start();
    const ref = a.addShape(box(0, 0, 0, 10, 20, 30));
    const [solid] = a.topology(ref).solids;
    const measures = counting(() => {
      expect(a.measures(solid!.solid).volume).toBeCloseTo(6000, 6);
      expect(a.measures(solid!.solid).volume).toBeCloseTo(6000, 6);
    });
    expect(measures).toBe(1);
  });

  it("takes a shape's volume measured before it was registered as its one solid's", () => {
    const a = start();
    const shape = k.makeCompound([box(0, 0, 0, 10, 20, 30)]);
    const measures = counting(() => {
      expect(a.volume(shape)).toBeCloseTo(6000, 6);
      const [solid] = a.topology(a.addShape(shape)).solids;
      expect(a.measures(solid!.solid).volume).toBeCloseTo(6000, 6);
    });
    expect(measures).toBe(1);
  });

  it('measures each solid of a shape that holds several', () => {
    const a = start();
    const shape = k.makeCompound([box(0, 0, 0, 10, 10, 10), box(20, 0, 0, 10, 10, 20)]);
    const measures = counting(() => {
      expect(a.volume(shape)).toBeCloseTo(3000, 6);
      const volumes = a.topology(a.addShape(shape)).solids.map((s) => a.measures(s.solid).volume);
      expect(volumes).toEqual([expect.closeTo(1000, 6), expect.closeTo(2000, 6)]);
    });
    expect(measures).toBe(3);
  });
});
