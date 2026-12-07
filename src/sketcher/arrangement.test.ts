import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, describe, expect, it } from 'vitest';
import { detectRegions } from '@tweakcad/format';
import type { Json } from './rows';
import { solvedSketchOf } from './solve';
import { knobDocument, openTestSession, pointXY, readsClean, rowsOf, type TestSession } from './testKit';
import { loadTestSolver } from './testSetup';
import { WorkingValues } from './values';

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
