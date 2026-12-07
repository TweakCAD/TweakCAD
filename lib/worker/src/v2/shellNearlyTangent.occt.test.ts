/**
 * Shell on the real kernel, sharp walls around an edge where two curved faces
 * meet at a few degrees: a bottle turned about Y whose shoulder leaves the
 * wall almost tangent and meets the neck at a concave corner. The offset wall
 * and the offset shoulder are intersected, so the inner edge between them is
 * exact and the hollow body is valid.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel } from 'occt-wasm';
import { makeSet, writeRecord, type NamedEntity, type Vec3 } from '@tweakcad/format';
import { DocBuilder, type SketchDraw } from './docBuilder';
import { evaluateDocument, type Evaluation } from './evaluate';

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
  const ev = evaluateDocument(d.document(), k, {});
  builds.push(ev);
  return ev;
}

const entities = (ev: Evaluation, d: DocBuilder) => [...ev.parts.get(d.partId)!.state.entities.values()];
const bodies = (ev: Evaluation, d: DocBuilder) => entities(ev, d).filter((e) => e.kind === 'body');
const centroid = (ev: Evaluation, e: NamedEntity) => ev.adapter.measures(e.key).centroid as Vec3;
const volume = (ev: Evaluation, e: NamedEntity) => ev.adapter.measures(e.key).volume as number;

/**
 * The bottle's half section on XY, X the radius: a base at y = -100, a wall of
 * radius 35 up to y = 20, the shoulder up to (14, 75.6), and a neck of radius
 * 14 up to the open top at y = 100.
 */
function bottle(d: DocBuilder, shoulder: (s: SketchDraw, from: string, to: string) => void): void {
  const s = d.sketch('xy', (x) => {
    const p = [
      x.point(0, -100),
      x.point(35, -100),
      x.point(35, 20),
      x.point(14, 75.6),
      x.point(14, 100),
      x.point(0, 100),
    ];
    x.line(p[0]!, p[1]!);
    x.line(p[1]!, p[2]!);
    shoulder(x, p[2]!, p[3]!);
    x.line(p[3]!, p[4]!);
    x.line(p[4]!, p[5]!);
    x.line(p[5]!, p[0]!);
  });
  d.feature('core.revolve', {
    profiles: makeSet([s.region([10, 0])]),
    axis: { along: { ref: { standard: { name: 'y' } }, reversed: d.val('false') } },
    sides: [{ full: {} }],
    thin: { solid: {} },
    operation: { op: d.val('"new"'), targets: { all: {} }, keepTools: d.val('false') },
  });
}

/** The bottle hollowed 2 mm inward through its top. */
function hollowed(shoulder: (s: SketchDraw, from: string, to: string) => void): { ev: Evaluation; d: DocBuilder } {
  const d0 = new DocBuilder();
  bottle(d0, shoulder);
  const ev0 = evaluate(d0);
  expect(ev0.pauses).toEqual([]);
  const state = ev0.parts.get(d0.partId)!.state;
  const body = bodies(ev0, d0)[0] as NamedEntity;
  const top = entities(ev0, d0).find((e) => e.kind === 'face' && Math.abs(centroid(ev0, e)[1] - 100) < 1e-6);
  expect(top).toBeDefined();

  const d = new DocBuilder();
  bottle(d, shoulder);
  for (const name of Object.values(ev0.names.toJson())) d.names.intern(name);
  d.feature('core.shell', {
    bodies: makeSet([{ entity: writeRecord(body, state, ev0.adapter) }]),
    remove: makeSet([{ entity: writeRecord(top as NamedEntity, state, ev0.adapter) }]),
    thickness: d.val('2 mm'),
    direction: d.val('"inside"'),
  });
  return { ev: evaluate(d), d };
}

describe('shell of a shoulder that leaves the wall at a few degrees', { timeout: 60_000 }, () => {
  it('intersects the offset wall and shoulder, for the volume the profiles give', () => {
    // The quadratic through (35, 20), (32.7, 51.1) and (14, 75.6) as a cubic: it leaves the wall at
    // 4.2 degrees. Quadrature of the outer and the 2 mm inner profile gives a wall of 81928.7 mm³;
    // the inner shoulder runs on past its end to meet the neck, which the kernel extends its own way.
    const { ev, d } = hollowed((x, from, to) => {
      x.curve('bezier', {
        start: from,
        c1: x.point(35 + (2 / 3) * (32.7 - 35), 20 + (2 / 3) * (51.1 - 20)),
        c2: x.point(14 + (2 / 3) * (32.7 - 14), 75.6 + (2 / 3) * (51.1 - 75.6)),
        end: to,
      });
    });
    expect(ev.pauses).toEqual([]);
    const [body] = bodies(ev, d) as [NamedEntity];
    expect(k.isValid(ev.adapter.handleOf(body.key))).toBe(true);
    expect(volume(ev, body)).toBeCloseTo(81928.7, -1);
  });

  it('hollows the spline-shouldered bottle of the hand test', () => {
    const { ev, d } = hollowed((x, from, to) => {
      x.curve('spline', { through: [from, x.point(27.20087670819881, 52.988720860127565), to] });
    });
    expect(ev.pauses).toEqual([]);
    const [body] = bodies(ev, d) as [NamedEntity];
    expect(k.isValid(ev.adapter.handleOf(body.key))).toBe(true);
  });
});
