/**
 * The kernel rule thin walls rely on (`grown` in thin.ts): a closed planar
 * wire offset by a positive distance grows the area it bounds, and by a
 * negative one shrinks it, whichever way the wire runs and whatever plane it
 * lies in; an inward offset it cannot hold leaves no wire.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { JoinType, OcctKernel, type ShapeHandle } from 'occt-wasm';

let k: OcctKernel;

beforeAll(async () => {
  k = await OcctKernel.init();
});

const polygon = (
  points: readonly (readonly [number, number])[],
  z: (p: readonly [number, number]) => number = () => 0,
) =>
  k.makeWire(
    points.map((p, i) => {
      const q = points[(i + 1) % points.length] as readonly [number, number];
      return k.makeLineEdge({ x: p[0], y: p[1], z: z(p) }, { x: q[0], y: q[1], z: z(q) });
    }),
  );

const areaOf = (wire: ShapeHandle) => k.getSurfaceArea(k.makeFace(wire));

/** The areas the wires of `wire` offset by `distance` bound. */
const offsetAreas = (wire: ShapeHandle, distance: number): number[] => {
  const offset = k.offsetWire2D(wire, distance, JoinType.Intersection);
  const wires = k.getShapeType(offset) === 'wire' ? [offset] : k.getSubShapes(offset, 'wire');
  return wires.map(areaOf);
};

const SQUARE = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
] as const;
const ELL = [
  [0, 0],
  [10, 0],
  [10, 4],
  [4, 4],
  [4, 10],
  [0, 10],
] as const;

describe('offsetWire2D sign', () => {
  it('grows a loop for a positive distance and shrinks it for a negative one, either way round', () => {
    for (const [points, grown, shrunk] of [
      [SQUARE, 144, 64],
      [ELL, 108, 28],
    ] as const) {
      for (const wire of [polygon(points), polygon([...points].reverse()), k.reverseShape(polygon(points))]) {
        expect(offsetAreas(wire, 1).map((a) => a.toFixed(6))).toEqual([grown.toFixed(6)]);
        expect(offsetAreas(wire, -1).map((a) => a.toFixed(6))).toEqual([shrunk.toFixed(6)]);
      }
    }
  });

  it('follows the loop, not its plane: a tilted loop and a circle on either normal', () => {
    for (const wire of [polygon(SQUARE, (p) => p[0] / 2), polygon([...SQUARE].reverse(), (p) => p[0] / 2)])
      expect(offsetAreas(wire, 1)[0]).toBeGreaterThan(areaOf(wire));
    for (const normal of [1, -1]) {
      const circle = k.makeWire([k.makeCircleEdge({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: normal }, 5)]);
      expect(offsetAreas(circle, 1)[0]).toBeCloseTo(Math.PI * 36, 6);
      expect(offsetAreas(circle, -1)[0]).toBeCloseTo(Math.PI * 16, 6);
    }
  });

  it('grows both loops of a holed face, as the face holds them, out of the area each bounds', () => {
    const region = k.cut(
      k.makeFace(
        polygon([
          [-20, -20],
          [20, -20],
          [20, 20],
          [-20, 20],
        ]),
      ),
      k.makeFace(polygon(SQUARE)),
    );
    const face = k.getSubShapes(region, 'face')[0] as ShapeHandle;
    for (const f of [face, k.reverseShape(face)]) {
      const outer = k.outerWire(f);
      for (const wire of k.getSubShapes(f, 'wire')) {
        const before = k.isSame(wire, outer) ? 1600 : 100;
        expect(offsetAreas(wire, 1)[0]).toBeGreaterThan(before);
        expect(offsetAreas(wire, -1)[0]).toBeLessThan(before);
      }
    }
  });

  it('leaves no wire where an inward offset is more than the loop holds', () => {
    expect(offsetAreas(polygon(SQUARE), -6)).toEqual([]);
  });
});
