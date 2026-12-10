import { describe, expect, it } from 'vitest';
import type { Json } from '@tweakcad/editor';
import { Docs } from '@tweakcad/worker/src/v2/assemblyDocs';
import { placedByJoints } from './joints';

/** An assembly of one plate part: a grounded base, a plate joined to it, a loose plate, and a joined pair grounded by nothing. */
function gauge() {
  const d = new Docs(5);
  const plate = d.part('Plate');
  const box = plate.box('10 mm', '10 mm', '2 mm', [0, 0, 1]);
  const a = d.assembly('Gauge');
  const of = { part: { id: plate.id } };
  const base = a.instance(of, { grounded: true });
  const joined = a.instance(of, { at: [0, 0, 2] });
  const loose = a.instance(of, { at: [30, 0, 0] });
  const first = a.instance(of, { at: [60, 0, 0] });
  const second = a.instance(of, { at: [60, 0, 2] });
  const on = (lower: string, upper: string) =>
    a.joint(
      'revolute',
      a.origin(d.planeFrame(d.faceThrough(lower, box, '+z'))),
      a.origin(d.planeFrame(d.faceThrough(upper, box, '-z'), { flip: true })),
    );
  on(base, joined);
  on(first, second);
  return { doc: d.document({ assembly: { id: a.id } }) as Json, assembly: a.id, base, joined, loose, first, second };
}

describe('which instances the joints place', () => {
  it('is every joined instance but a grounded one, and the first of a group grounded by nothing', () => {
    const g = gauge();
    expect(placedByJoints(g.doc, g.assembly, g.base)).toBe(false);
    expect(placedByJoints(g.doc, g.assembly, g.joined)).toBe(true);
    expect(placedByJoints(g.doc, g.assembly, g.loose)).toBe(false);
    // A group joined to nothing grounded stays where its first instance stands (12.2).
    expect(placedByJoints(g.doc, g.assembly, g.first)).toBe(false);
    expect(placedByJoints(g.doc, g.assembly, g.second)).toBe(true);
  });
});
