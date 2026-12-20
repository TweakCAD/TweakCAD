/**
 * Coils on the real kernel: a section shape swept along a helix by turns and
 * height, turns and pitch, or height and pitch, either hand, as a new body or
 * cutting another.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel, type ShapeHandle } from 'occt-wasm';
import { readDocument, type NamedEntity } from '@tweakcad/format';
import { DocBuilder } from '../docBuilder';
import { evaluateDocument, type Evaluation } from '../evaluate';
import { cylinder } from '../primitivesDocs';
import { EvaluationService } from '../service/service';
import type { BodyDisplay } from '../service/types';
import { sectionCorners } from './coil';

type Json = Record<string, unknown>;
let k: OcctKernel;
const builds: Evaluation[] = [];

beforeAll(async () => {
  k = await OcctKernel.init();
});
afterAll(() => {
  for (const b of builds) b.adapter.dispose();
  k.releaseAll();
});

function evaluate(d: DocBuilder): Evaluation {
  const doc = d.document();
  const read = readDocument(JSON.parse(JSON.stringify(doc)));
  expect(read.diagnostics.filter((x) => x.severity !== 'ignore')).toEqual([]);
  const ev = evaluateDocument(doc, k);
  builds.push(ev);
  return ev;
}

function build(d: DocBuilder): Evaluation {
  const ev = evaluate(d);
  expect(ev.pauses).toEqual([]);
  return ev;
}

interface CoilOptions {
  advance?: Json;
  height?: string | null;
  kind?: string;
  size?: string;
  diameter?: string;
  hand?: 'left' | 'right';
  op?: string;
}

/** A coil about the part's z axis from the origin, a section shape on a helix of `diameter`. */
function coil(d: DocBuilder, o: CoilOptions = {}): string {
  const height = o.height === undefined ? '20 mm' : o.height;
  return d.feature('core.coil', {
    axis: {
      through: {
        point: { of: { ref: { standard: { name: 'origin' } } } },
        direction: { normal: { ref: { standard: { name: 'xy' } }, reversed: d.val('false') } },
      },
    },
    diameter: d.val(o.diameter ?? '20 mm'),
    advance: o.advance ?? { turns: { t: d.val('5') } },
    ...(height === null ? {} : { height: d.val(height) }),
    ...(o.hand ? { handedness: d.val(`"${o.hand}"`) } : {}),
    section: { shape: { kind: d.val(`"${o.kind ?? 'round'}"`), size: d.val(o.size ?? '2 mm') } },
    operation: { op: d.val(`"${o.op ?? 'new'}"`), targets: { all: {} }, keepTools: d.val('false') },
  });
}

const bodies = (ev: Evaluation, d: DocBuilder) =>
  [...ev.parts.get(d.partId)!.state.entities.values()].filter((e) => e.kind === 'body');
const volume = (ev: Evaluation, e: NamedEntity) => ev.adapter.measures(e.key).volume as number;
const handles = (ev: Evaluation, d: DocBuilder): ShapeHandle[] => [...ev.parts.get(d.partId)!.shapes.values()];

/** The volume of the part's solids inside a 0.5 mm cube about `p`. */
function near(ev: Evaluation, d: DocBuilder, p: [number, number, number]): number {
  const r = 0.25;
  const cube = k.makeBoxFromCorners(
    { x: p[0] - r, y: p[1] - r, z: p[2] - r },
    { x: p[0] + r, y: p[1] + r, z: p[2] + r },
  );
  return handles(ev, d).reduce((sum, h) => sum + k.getVolume(k.common(h, cube)), 0);
}

/** Pappus for a screw motion: the section's area times the path its centroid runs, `turns` times round. */
const screwVolume = (area: number, centroidRadius: number, turns: number) =>
  area * 2 * Math.PI * centroidRadius * turns;

describe('coil of a section shape', { timeout: 120_000 }, () => {
  it('sweeps a round section by turns and height, centred on the helix', () => {
    const d = new DocBuilder();
    coil(d);
    const ev = build(d);
    const [body] = bodies(ev, d);
    expect(bodies(ev, d)).toHaveLength(1);
    expect(volume(ev, body as NamedEntity)).toBeCloseTo(screwVolume(Math.PI, 10, 5), 0);
    // It starts on the part's x axis, the section centred on the XY plane, and climbs 20 mm.
    // Half the cube about the start lies before the coil's end.
    expect(near(ev, d, [10, 0, 0])).toBeCloseTo(0.0625, 3);
    const box = k.getBoundingBox(handles(ev, d)[0] as ShapeHandle);
    expect(box.zmin).toBeCloseTo(-1, 1);
    expect(box.zmax).toBeCloseTo(21, 1);
  });

  it('runs turns and pitch to a height of their product, and height and pitch to its turns', () => {
    const byTurnsAndPitch = new DocBuilder();
    coil(byTurnsAndPitch, {
      advance: { turnsAndPitch: { t: byTurnsAndPitch.val('3'), p: byTurnsAndPitch.val('5 mm') } },
      height: null,
    });
    let ev = build(byTurnsAndPitch);
    let box = k.getBoundingBox(handles(ev, byTurnsAndPitch)[0] as ShapeHandle);
    expect(box.zmax).toBeCloseTo(16, 1);
    expect(volume(ev, bodies(ev, byTurnsAndPitch)[0] as NamedEntity)).toBeCloseTo(screwVolume(Math.PI, 10, 3), 0);

    const byPitch = new DocBuilder();
    coil(byPitch, { advance: { pitch: { p: byPitch.val('4 mm') } }, height: '10 mm' });
    ev = build(byPitch);
    box = k.getBoundingBox(handles(ev, byPitch)[0] as ShapeHandle);
    expect(box.zmax).toBeCloseTo(11, 1);
    expect(volume(ev, bodies(ev, byPitch)[0] as NamedEntity)).toBeCloseTo(screwVolume(Math.PI, 10, 2.5), 0);
  });

  it('sweeps square and triangular sections, each centred on the helix', () => {
    const triangle = (Math.sqrt(3) / 4) * 4;
    const height = (Math.sqrt(3) / 2) * 2;
    const cases: [string, number, number][] = [
      ['square', 4, 10],
      // The centroid lies a third of the way from the side along the axis, the box centre on the helix.
      ['triangleExternal', triangle, 10 - height / 6],
      ['triangleInternal', triangle, 10 + height / 6],
    ];
    for (const [kind, area, centroid] of cases) {
      const d = new DocBuilder();
      coil(d, { kind });
      const ev = build(d);
      expect(volume(ev, bodies(ev, d)[0] as NamedEntity), kind).toBeCloseTo(screwVolume(area, centroid, 5), 0);
    }
  });

  it('points an external triangle away from the axis and an internal one towards it', () => {
    const tip = (kind: string) => {
      const d = new DocBuilder();
      coil(d, { kind });
      const ev = build(d);
      return [near(ev, d, [10.7, 0, 0]), near(ev, d, [9.3, 0, 0])];
    };
    const [outward, inward] = tip('triangleExternal');
    expect(outward).toBeGreaterThan(0.01);
    expect(inward).toBeGreaterThan(outward as number);
    const [outward2, inward2] = tip('triangleInternal');
    expect(outward2).toBeGreaterThan(inward2 as number);
  });

  it('winds right-handed by default and left-handed when asked', () => {
    const quarter = (hand?: 'left' | 'right') => {
      const d = new DocBuilder();
      coil(d, hand ? { hand } : {});
      const ev = build(d);
      // A quarter turn up (pitch 4): at +y for a right-handed coil about +z, at −y for a left-handed one.
      return [near(ev, d, [0, 10, 1]), near(ev, d, [0, -10, 1])];
    };
    for (const hand of [undefined, 'right'] as const) {
      const [plusY, minusY] = quarter(hand);
      expect(plusY).toBeGreaterThan(0.1);
      expect(minusY).toBe(0);
    }
    const [plusY, minusY] = quarter('left');
    expect(plusY).toBe(0);
    expect(minusY).toBeGreaterThan(0.1);
  });

  it('names every face of a square coil apart', () => {
    const d = new DocBuilder();
    coil(d, { kind: 'square' });
    const ev = build(d);
    const faces = [...ev.parts.get(d.partId)!.state.entities.values()].filter((e) => e.kind === 'face');
    expect(faces.length).toBeGreaterThanOrEqual(6);
    expect(new Set(faces.map((f) => JSON.stringify([f.ladder, f.branch]))).size).toBe(faces.length);
  });

  it('cuts a groove into a cylinder of its own diameter, and joins onto it what the cut takes away', () => {
    const cylinderVolume = Math.PI * 10 * 10 * 20;
    for (const kind of ['round', 'square', 'triangleExternal']) {
      const after = (op: string) => {
        const d = new DocBuilder();
        cylinder(d, 10, 20, { at: [0, 0, 10] });
        coil(d, { kind, op, advance: { turns: { t: d.val('3') } }, height: '12 mm' });
        const ev = build(d);
        expect(bodies(ev, d), `${kind} ${op}`).toHaveLength(1);
        return volume(ev, bodies(ev, d)[0] as NamedEntity);
      };
      const alone = new DocBuilder();
      coil(alone, { kind, advance: { turns: { t: alone.val('3') } }, height: '12 mm' });
      const ev = build(alone);
      const tool = volume(ev, bodies(ev, alone)[0] as NamedEntity);
      const removed = cylinderVolume - after('cut');
      const added = after('join') - cylinderVolume;
      // The section straddles the cylinder's face: some of it lies inside, the rest outside.
      expect(removed, kind).toBeGreaterThan(0.2 * tool);
      expect(added, kind).toBeGreaterThan(0.2 * tool);
      expect(removed + added, kind).toBeCloseTo(tool, 1);
    }
  });

  it('pauses when the turns run into each other or the section reaches the axis', () => {
    const tight = new DocBuilder();
    coil(tight, { advance: { pitch: { p: tight.val('2 mm') } } });
    expect(evaluate(tight).pauses.map((p) => p.message)).toEqual([
      "the coil's turns run into each other: make the pitch larger than the section",
    ]);
    const narrow = new DocBuilder();
    coil(narrow, { diameter: '3 mm', size: '3 mm', advance: { pitch: { p: narrow.val('5 mm') } } });
    expect(evaluate(narrow).pauses.map((p) => p.message)).toEqual([
      'the coil section reaches its axis: make the diameter larger',
    ]);
    const unknown = new DocBuilder();
    coil(unknown, { kind: 'hexagon' });
    expect(evaluate(unknown).pauses).toHaveLength(1);
  });

  it('places a triangle with one side along the axis, centred on its box', () => {
    const corners = sectionCorners('triangleExternal', 2) as [number, number][];
    const h = Math.sqrt(3) / 2;
    expect(corners.map(([a]) => a).sort()).toEqual([-h, -h, h].map((x) => x / 1).sort());
    expect(Math.max(...corners.map(([, b]) => b)) - Math.min(...corners.map(([, b]) => b))).toBeCloseTo(2, 12);
  });

  it('shows a round coil in a mesh of tens of thousands of triangles, its tube still round', () => {
    const d = new DocBuilder();
    coil(d, { advance: { turnsAndPitch: { t: d.val('5'), p: d.val('6 mm') } }, height: null });
    const service = new EvaluationService(k);
    try {
      const display = service.evaluate(d.document());
      const [body] = display.definitions.flatMap((def) => def.bodies);
      const triangles = (body as BodyDisplay).mesh.indices.length / 3;
      // Thirty-odd steps round the tube and a few hundred along it.
      expect(triangles).toBeGreaterThan(20_000);
      expect(triangles).toBeLessThan(60_000);
    } finally {
      service.release();
    }
  });
});
