import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, describe, expect, it } from 'vitest';
import { detectRegions } from '@tweakcad/format';
import type { Json } from './rows';
import { solvedSketchOf } from './solve';
import { knobDocument, openTestSession, pointXY, readsClean, rowsOf, type TestSession } from './testKit';
import { loadTestSolver } from './testSetup';
import { WorkingValues } from './values';
import { PLACEMENT_TEXT, TestDoc } from '../../lib/editor/src/testDocs';

let gcs: GcsWrapper;
beforeAll(async () => {
  gcs = await loadTestSolver();
});

/** The knob drawn with its outer top at `drawnTop`, and a Dim V from the origin to that corner placed beside it. */
function knobWithHeight(drawnTop: number) {
  const knob = knobDocument(drawnTop);
  const t = openTestSession(gcs, knob.doc, knob.part, knob.feature);
  t.session.setTool('dimensionY');
  t.click(0, 0);
  t.click(0, drawnTop);
  t.click(-6, drawnTop / 2);
  const height = rowsOf(t.inputs(), 'constraints').at(-1) as Json;
  expect(height).toMatchObject({ kind: 'distanceY', solved: drawnTop });
  return { t, knob, height: height.id as string };
}

const regions = (t: TestSession) =>
  detectRegions(solvedSketchOf(t.inputs(), new WorkingValues(t.editor.document)) ?? { points: [], curves: [] }).regions
    .length;

describe('a dimension keeps the drawn arrangement', () => {
  it('sets the knob height from a drawing 1.6 times too tall with the inner top still under the outer top', () => {
    for (const drawnTop of [32, 60]) {
      const { t, knob, height } = knobWithHeight(drawnTop);
      expect(t.session.setDimension(height, 'h').ok).toBe(true);
      const inputs = t.inputs();
      expect(pointXY(inputs, knob.points.outerTop)[1]).toBeCloseTo(20, 6);
      expect(pointXY(inputs, knob.points.innerTop)[1]).toBeCloseTo(18, 6);
      expect(regions(t)).toBe(1);
      expect(t.session.getState()).toMatchObject({ dof: 0, crossing: false });
      expect(readsClean(t.editor)).toBe(true);
    }
  });

  it('refuses a value the outline cannot reach without folding over, and writes nothing', () => {
    const { t, height } = knobWithHeight(32);
    expect(t.session.setDimension(height, 'h').ok).toBe(true);
    const before = t.editor.save();
    // At 1 mm the inner top (2 mm lower) would go under the base.
    const refused = t.session.setDimension(height, '1 mm');
    expect(refused.ok).toBe(false);
    expect(t.session.getState().message).toBe('That would fold the outline over itself');
    expect(t.editor.save()).toBe(before);
  });

  it('says so in the status when the outline crosses itself', () => {
    const knob = knobDocument(20);
    // The inner top drawn above the outer top: the outline crosses itself, as the lane's crossed sketch did.
    const inputs = (knob.doc.parts as Json[])[0]?.timeline as Json[];
    for (const p of rowsOf(inputs[0]?.inputs as Json, 'points'))
      if (p.id === knob.points.innerTop || p.id === knob.points.innerCorner) p.y = 22;
    const t = openTestSession(gcs, knob.doc, knob.part, knob.feature);
    expect(t.session.getState().crossing).toBe(true);
    expect(regions(t)).toBe(2);
  });
});

/**
 * A box's cavity outline as solved at `L` = 60 (hand test S5-43): a
 * rectangle x 3…57, y -3…-37, its top edge `L - 6` long and 34 deep, its
 * left and top edges each 3 from the sketch origin.
 */
function cavityDocument() {
  const t = new TestDoc();
  const part = t.part('Part 1');
  const L = t.parameter('L', '60 mm');
  (part.parameters as Json[]).push(t.table('Part 1', [L]));
  const points = (
    [
      [3, -3],
      [57, -3],
      [57, -37],
      [3, -37],
    ] as const
  ).map(([x, y]) => t.point(x, y));
  const pid = (i: number) => points[i]?.id as string;
  const lines = points.map((_, i) => t.line(pid(i), pid((i + 1) % 4)));
  const lid = (i: number) => lines[i]?.id as string;
  const on = () => ({ active: t.flag(true) });
  const along = (kind: 'horizontal' | 'vertical', i: number) => ({
    id: t.id('con'),
    kind,
    ...on(),
    of: { curve: { id: lid(i) } },
  });
  const distance = (a: Json, b: Json, text: string, refs: Record<string, string>, solved: number) => ({
    id: t.id('con'),
    kind: 'distance',
    ...on(),
    a,
    b,
    value: t.val(text, refs),
    solved,
    label: { auto: {} },
  });
  const origin = { sketchStandard: { name: 'origin' } };
  const length = distance({ point: { id: pid(0) } }, { point: { id: pid(1) } }, 'L - 6 mm', { L: L.id as string }, 54);
  const inputs: Json = {
    frame: {
      attach: {
        support: [{ standard: { name: 'xy' } }],
        mode: t.val('"plane"'),
        offset: t.val(PLACEMENT_TEXT),
        flip: t.flag(false),
      },
    },
    points,
    curves: lines,
    constraints: [
      along('horizontal', 0),
      along('vertical', 1),
      along('horizontal', 2),
      along('vertical', 3),
      length,
      distance({ point: { id: pid(3) } }, { point: { id: pid(0) } }, '34 mm', {}, 34),
      distance(origin, { curve: { id: lid(3) } }, '3 mm', {}, 3),
      distance(origin, { curve: { id: lid(0) } }, '3 mm', {}, 3),
    ],
    regions: [],
    retired: [],
    text: [],
  };
  const feature = t.feature('core.sketch', inputs, 'Sketch 1');
  (part.timeline as Json[]).push(feature);
  return {
    doc: t.document(),
    part: part.id as string,
    feature: feature.id as string,
    length: length.id,
    corners: points.map((p) => p.id as string),
  };
}

describe('a dimension keeps the side a distance holds a point on', () => {
  it('sets the cavity length far past its drawn length with its left edge still 3 right of the origin', () => {
    for (const [text, right] of [
      ['74 mm', 77],
      ['L + 34 mm', 97],
      ['394 mm', 397],
    ] as const) {
      const c = cavityDocument();
      const t = openTestSession(gcs, c.doc, c.part, c.feature);
      expect(t.session.setDimension(c.length, text).ok).toBe(true);
      const inputs = t.inputs();
      const [tl, tr, br, bl] = c.corners.map((p) => pointXY(inputs, p));
      expect(tl?.[0]).toBeCloseTo(3, 6);
      expect(tl?.[1]).toBeCloseTo(-3, 6);
      expect(tr?.[0]).toBeCloseTo(right, 6);
      expect(br?.[1]).toBeCloseTo(-37, 6);
      expect(bl?.[0]).toBeCloseTo(3, 6);
      expect(t.session.getState()).toMatchObject({ dof: 0, crossing: false });
      expect(readsClean(t.editor)).toBe(true);
    }
  });
});
