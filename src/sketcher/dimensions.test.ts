import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, describe, expect, it } from 'vitest';
import { fieldText, formatNumber, valueText } from './dimensions';
import type { Json } from './rows';
import { openTestSession, pointXY, readsClean, rowsOf, sketchDocument, type TestSession } from './testKit';
import { loadTestSolver } from './testSetup';

let gcs: GcsWrapper;
beforeAll(async () => {
  gcs = await loadTestSolver();
});

function line(t: TestSession, a: [number, number], b: [number, number]): Json {
  t.session.setTool('line');
  t.click(...a);
  t.click(...b);
  t.key('Escape');
  return rowsOf(t.inputs(), 'curves').at(-1) as Json;
}

const length = (inputs: Json, l: Json) => {
  const [a, b] = [pointXY(inputs, l.start as string), pointXY(inputs, l.end as string)];
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
};

const lastConstraint = (t: TestSession) => rowsOf(t.inputs(), 'constraints').at(-1) as Json;

describe('placing dimensions', () => {
  it('dimensions a line by its ends, with the label where placed and named for use in expressions', () => {
    const t = openTestSession(gcs);
    const l = line(t, [10, 10], [40, 50]);
    t.session.setTool('dimension');
    t.click(25, 30);
    t.click(10, 40);
    const dim = lastConstraint(t);
    expect(dim).toMatchObject({
      kind: 'distance',
      a: { point: { id: l.start } },
      b: { point: { id: l.end } },
      solved: 50,
      label: { at: { p: [10, 40] } },
      value: { name: 'd1', def: { expr: { text: '50 mm', grammar: 1, refs: {} } } },
    });
    expect(t.session.getState().editing).toBe(dim.id);
    expect(t.session.labels()).toEqual([
      { id: dim.id, at: [10, 40, 0], text: '50 mm', expression: '50 mm', unit: 'mm' },
    ]);
    expect(t.editor.store.undoLabel()).toBe('Add dimension');
    expect(readsClean(t.editor)).toBe(true);
  });

  it('Dim H and Dim V of two picks follow the cursor, then place the label at the click with its value open', () => {
    const t = openTestSession(gcs);
    t.session.setTool('circle');
    t.click(4, 4);
    t.click(6, 4);
    const circle = rowsOf(t.inputs(), 'curves').at(-1) as Json;
    const constraints = () => rowsOf(t.inputs(), 'constraints').length;

    t.session.setTool('dimensionX');
    t.click(0, 0);
    t.click(4, 4);
    // Nothing is written until the label is placed; it follows the cursor meanwhile.
    const before = constraints();
    t.move(3, -6);
    expect(t.session.labels()).toEqual([
      { id: expect.any(String), at: [3, -6, 0], text: '4 mm', expression: '4 mm', unit: 'mm', placing: true },
    ]);
    expect(t.session.getState().prompt).toBe('Click where the label goes');
    expect(constraints()).toBe(before);
    t.click(3, -6);
    const h = lastConstraint(t);
    expect(h).toMatchObject({
      kind: 'distanceX',
      b: { point: { id: circle.center } },
      solved: 4,
      label: { at: { p: [3, -6] } },
    });
    expect(t.session.getState().editing).toBe(h.id);
    expect(t.session.labels()).toEqual([{ id: h.id, at: [3, -6, 0], text: '4 mm', expression: '4 mm', unit: 'mm' }]);
    expect(t.session.setDimension(h.id as string, '10').ok).toBe(true);
    expect(pointXY(t.inputs(), circle.center as string)[0]).toBeCloseTo(10, 6);
    // A whole expression with no unit is in the field's unit, as a bare number is.
    expect(t.session.setDimension(h.id as string, '16.2/sqrt(3)').ok).toBe(true);
    expect(pointXY(t.inputs(), circle.center as string)[0]).toBeCloseTo(16.2 / Math.sqrt(3), 6);
    expect(t.session.labels()[0]?.expression).toBe('16.2 mm / sqrt(3)');
    expect(t.session.setDimension(h.id as string, '10').ok).toBe(true);

    t.session.setTool('dimensionY');
    t.click(0, 0);
    t.click(10, 4);
    t.click(-8, 2);
    const v = lastConstraint(t);
    expect(v).toMatchObject({ kind: 'distanceY', solved: 4, label: { at: { p: [-8, 2] } } });
    expect(t.session.getState().editing).toBe(v.id);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('a line a dozen pixels long is picked by its middle, its ends by clicks near them', () => {
    const t = openTestSession(gcs);
    line(t, [10, 10], [10, 30]);
    const step = line(t, [10.05, 30], [11.2, 30]);
    t.session.setTool('dimension');
    t.click(10.6, 30);
    expect(t.session.getState().selection).toEqual([step.id]);
    t.click(10.6, 35);
    expect(lastConstraint(t)).toMatchObject({ kind: 'distance', solved: expect.closeTo(1.2, 6) });
    t.click(11.15, 30.05);
    expect(t.session.getState().selection).toEqual([step.end]);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('refuses a value that is no length in words, led by the dimension, never with where in the text', () => {
    const t = openTestSession(gcs);
    line(t, [10, 10], [40, 50]);
    t.session.setTool('dimension');
    t.click(25, 30);
    t.click(10, 40);
    const dim = lastConstraint(t);
    const refused = (text: string) => {
      const r = t.session.setDimension(dim.id as string, text);
      return r.ok ? null : r.error.message;
    };
    // `width` is the part's parameter, a length.
    expect(refused('width * width')).toBe('Distance: a length is needed here, not an area');
    expect(refused('nope * 2')).toBe('Distance: nope is not a parameter or named value here');
    expect(refused('sqrt(width)')).toMatch(/^Distance: sqrt cannot take a scalar of length/);
    expect(refused('sqrt(width)')).not.toMatch(/offset/);
    expect(lastConstraint(t)).toMatchObject({ solved: 50 });
  });

  it('Escape drops a dimension being placed', () => {
    const t = openTestSession(gcs);
    line(t, [10, 10], [40, 50]);
    t.session.setTool('dimensionY');
    const before = t.editor.save();
    t.click(10, 10);
    t.click(40, 50);
    t.move(60, 30);
    expect(t.session.labels()).toHaveLength(1);
    t.key('Escape');
    expect(t.session.labels()).toEqual([]);
    expect(t.editor.save()).toBe(before);
    expect(t.session.tool).toBe('dimensionY');
  });

  it('Dim H and Dim V give the same dimension in either order: a line clicked near its end stands for that end, the axis across for the origin', () => {
    const cases = [
      { tool: 'dimensionX', kind: 'distanceX', other: [0, 0], value: 56 },
      { tool: 'dimensionY', kind: 'distanceY', other: [0, 0], value: 5 },
      // The axis across the measure, clicked well away from the origin.
      { tool: 'dimensionX', kind: 'distanceX', other: [0, -30], value: 56 },
      { tool: 'dimensionY', kind: 'distanceY', other: [30, 0], value: 5 },
    ] as const;
    for (const c of cases) {
      for (const lineFirst of [true, false]) {
        const t = openTestSession(gcs);
        // A slanted line, clicked on itself just above its lower end.
        const l = line(t, [56, 5], [59, 20]);
        t.session.setTool(c.tool);
        const near: [number, number] = [56.3, 6.5];
        const [first, second] = lineFirst ? [near, c.other] : [c.other, near];
        t.click(...first);
        t.click(...second);
        expect(t.session.getState().message).toBeNull();
        t.click(30, -10);
        expect(lastConstraint(t)).toMatchObject({
          kind: c.kind,
          a: { sketchStandard: { name: 'origin' } },
          b: { point: { id: l.start } },
          solved: c.value,
        });
      }
    }
  });

  it('measures along an axis, ordered so the value is positive', () => {
    const t = openTestSession(gcs);
    const l = line(t, [40, 25], [10, 10]);
    t.session.setTool('dimensionX');
    t.click(25, 17.5);
    t.click(25, 0);
    expect(lastConstraint(t)).toMatchObject({
      kind: 'distanceX',
      a: { point: { id: l.end } },
      b: { point: { id: l.start } },
      solved: 30,
    });
    t.session.setTool('dimensionY');
    t.click(25, 17.5);
    t.click(50, 17);
    expect(lastConstraint(t)).toMatchObject({ kind: 'distanceY', solved: 15 });
  });

  it('a circle by its diameter, an arc by its radius, two lines by their angle, a point and a line by their distance', () => {
    const t = openTestSession(gcs);
    t.session.setTool('circle');
    t.click(20, 20);
    t.click(26, 20);
    t.session.setTool('dimension');
    t.click(26, 20);
    t.click(40, 40);
    expect(lastConstraint(t)).toMatchObject({
      kind: 'diameter',
      solved: 12,
      value: { def: { expr: { text: '12 mm' } } },
    });

    t.session.setTool('arc');
    t.click(90, 10);
    t.click(70, 10);
    t.click(80, 20);
    t.session.setTool('dimension');
    t.click(80, 20);
    t.click(100, 30);
    expect(lastConstraint(t)).toMatchObject({ kind: 'radius', solved: 10 });

    const a = line(t, [10, 60], [50, 60]);
    const b = line(t, [10, 70], [40, 100]);
    t.session.setTool('dimension');
    t.click(30, 60);
    t.click(25, 85);
    t.click(60, 90);
    const angle = lastConstraint(t);
    expect(angle).toMatchObject({ kind: 'angle', a: { curve: { id: a.id } }, b: { curve: { id: b.id } } });
    expect(angle.solved as number).toBeCloseTo(45, 9);
    expect(t.session.labels().find((l) => l.id === angle.id)?.text).toBe('45°');

    t.session.setTool('point');
    t.click(30, 130);
    t.session.setTool('dimension');
    t.click(30, 130);
    t.click(30, 60);
    t.click(60, 100);
    expect(lastConstraint(t)).toMatchObject({ kind: 'distance', b: { curve: { id: a.id } }, solved: 70 });
    expect(readsClean(t.editor)).toBe(true);
  });

  it('an ellipse alone by its major radius', () => {
    const t = openTestSession(gcs);
    t.session.setTool('ellipse');
    t.click(40, 40);
    t.click(60, 40);
    t.click(40, 50);
    const e = rowsOf(t.inputs(), 'curves').at(-1) as Json;
    expect(e.kind).toBe('ellipse');
    t.session.setTool('dimension');
    t.click(40, 50);
    t.click(100, 100);
    expect(lastConstraint(t)).toMatchObject({
      kind: 'distance',
      a: { point: { id: e.center } },
      b: { point: { id: e.majorEnd } },
      solved: 20,
    });
    expect(readsClean(t.editor)).toBe(true);
  });

  it('an ellipse by its minor radius when the label is placed off its minor axis, both radii then driving it', () => {
    const t = openTestSession(gcs);
    t.session.setTool('ellipse');
    t.click(40, 40);
    t.click(60, 40);
    t.click(40, 50);
    const e = rowsOf(t.inputs(), 'curves').at(-1) as Json;
    t.session.setTool('dimension');
    t.click(40, 50);
    t.click(42, 75);
    const minor = lastConstraint(t);
    expect(minor).toMatchObject({ kind: 'radius', curve: { curve: { id: e.id } }, solved: 10 });
    expect(t.session.labels().find((l) => l.id === minor.id)?.text).toBe('R 10 mm');
    t.session.clearEditing();
    t.session.setTool('dimension');
    t.click(40, 50);
    t.click(85, 42);
    const major = lastConstraint(t);
    expect(major).toMatchObject({ kind: 'distance', a: { point: { id: e.center } }, b: { point: { id: e.majorEnd } } });
    t.session.clearEditing();
    expect(t.session.setDimension(minor.id as string, '7').ok).toBe(true);
    expect(t.session.setDimension(major.id as string, '30').ok).toBe(true);
    const inputs = t.inputs();
    const row = rowsOf(inputs, 'curves').find((c) => c.id === e.id) as Json;
    expect(row.minorRadius).toBeCloseTo(7, 6);
    const [c, m] = [pointXY(inputs, e.center as string), pointXY(inputs, e.majorEnd as string)];
    expect(Math.hypot(m[0] - c[0], m[1] - c[1])).toBeCloseTo(30, 6);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('refuses a major radius shorter than the minor one in words, with or without the minor dimensioned', () => {
    const t = openTestSession(gcs);
    t.session.setTool('ellipse');
    t.click(40, 40);
    t.click(60, 40);
    t.click(40, 50);
    const e = rowsOf(t.inputs(), 'curves').at(-1) as Json;
    t.session.setTool('dimension');
    t.click(40, 50);
    t.click(85, 42);
    const major = lastConstraint(t);
    t.session.clearEditing();
    const before = t.editor.save();
    const refused = t.session.setDimension(major.id as string, '5');
    expect(refused.ok).toBe(false);
    expect(t.session.getState().message).toBe("An ellipse's major radius can't be shorter than its minor radius");
    // Nothing flattened: the ellipse is as it was.
    expect(t.editor.save()).toBe(before);
    expect((rowsOf(t.inputs(), 'curves').find((c) => c.id === e.id) as Json).minorRadius).toBeCloseTo(10, 6);
    // With the minor radius dimensioned too, the same words.
    t.session.setTool('dimension');
    t.click(40, 50);
    t.click(42, 75);
    t.session.clearEditing();
    expect(t.session.setDimension(major.id as string, '5').ok).toBe(false);
    expect(t.session.getState().message).toBe("An ellipse's major radius can't be shorter than its minor radius");
  });

  it('refuses a dimension the sketch already sets', () => {
    const t = openTestSession(gcs);
    line(t, [10, 10], [40, 10]);
    t.session.setTool('dimensionY');
    const before = t.editor.save();
    t.click(25, 10);
    t.click(25, 0);
    expect(t.session.getState().message).toBe('That would over-constrain the sketch');
    expect(t.editor.save()).toBe(before);
  });
});

describe('dimensions to projected curves', () => {
  /** A session on a sketch holding two projected lines, at y = 40 and y = -40, from -30 to 30. */
  function projected() {
    const made = sketchDocument();
    const sketch = ((made.doc.parts as Json[])[0]?.timeline as Json[]).find((f) => f.id === made.feature) as Json;
    const ids = [made.t.id('crv'), made.t.id('crv')];
    for (const id of ids) {
      ((sketch.inputs as Json).curves as Json[]).push({
        id,
        kind: 'external',
        construction: made.t.flag(false),
        origin: { drawn: {} },
        source: { standard: { name: 'x' } },
        defining: made.t.flag(false),
        mode: made.t.val('"project"'),
      });
    }
    const t = openTestSession(gcs, made.doc, made.part, made.feature);
    t.session.setExternals(
      ids.map((id, n) => ({
        id: id as string,
        shape: { kind: 'line' as const, start: [-30, n === 0 ? 40 : -40], end: [30, n === 0 ? 40 : -40] },
        bounds: false,
      })),
    );
    return { t, top: ids[0] as string, bottom: ids[1] as string };
  }

  it('dimensions a sketch line and a point to a projected line, driving only the sketch geometry', () => {
    const { t, top } = projected();
    const l = line(t, [-10, 20], [10, 20]);
    t.session.setTool('dimension');
    t.click(0, 40);
    t.click(0, 20);
    t.click(15, 30);
    expect(t.session.getState().message).toBeNull();
    const across = lastConstraint(t);
    expect(across).toMatchObject({ kind: 'distance', b: { external: { id: top } }, solved: 20 });
    t.session.clearEditing();
    expect(t.session.setDimension(across.id as string, '12').ok).toBe(true);
    expect(pointXY(t.inputs(), l.start as string)[1]).toBeCloseTo(28, 6);
    // A free point to the projected line.
    const free = line(t, [-20, 0], [-25, 10]);
    t.session.setTool('dimension');
    t.click(-25, 10);
    t.click(-28, 40);
    t.click(-35, 25);
    expect(lastConstraint(t)).toMatchObject({ kind: 'distance', b: { external: { id: top } }, solved: 30 });
    t.session.clearEditing();
    expect(t.session.setDimension(lastConstraint(t).id as string, '25').ok).toBe(true);
    expect(pointXY(t.inputs(), free.end as string)[1]).toBeCloseTo(15, 6);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('refuses a dimension between two projected curves in words: it would only measure', () => {
    const { t } = projected();
    const before = t.editor.save();
    t.session.setTool('dimension');
    t.click(0, 40);
    t.click(0, -40);
    expect(t.session.getState().message).toBe(
      'Projected curves are fixed: dimension them to the sketch’s own geometry',
    );
    t.click(20, 0);
    expect(t.editor.save()).toBe(before);
  });
});

describe('dimensions against the origin and axes', () => {
  it('measures and labels them, and solves them when edited', () => {
    const t = openTestSession(gcs);
    const l = line(t, [10, 0.3], [40, 20]);
    const rows = t.inputs();
    expect(pointXY(rows, l.start as string)[1]).toBeCloseTo(0, 12);
    // A horizontal dimension from the origin to the line's start, written as the sketcher writes one.
    const dim = {
      id: t.editor.newId('con'),
      kind: 'distanceX',
      active: { id: t.editor.newId('val'), def: { expr: { text: 'true', grammar: 1, refs: {} } } },
      a: { sketchStandard: { name: 'origin' } },
      b: { point: { id: l.start } },
      value: { id: t.editor.newId('val'), name: 'd1', def: { expr: { text: '10 mm', grammar: 1, refs: {} } } },
      solved: 10,
      label: { auto: {} },
    };
    expect(t.editor.dispatch({ type: 'editSketch', sketch: t.host.feature, add: { constraints: [dim] } }).ok).toBe(
      true,
    );
    expect(t.session.labels()).toEqual([expect.objectContaining({ id: dim.id, text: '10 mm', at: [5, -4, 0] })]);
    expect(t.session.setDimension(dim.id, '15 mm').ok).toBe(true);
    expect(pointXY(t.inputs(), l.start as string)[0]).toBeCloseTo(15, 9);
    // A bare number is in the label's unit, millimetres.
    expect(t.session.setDimension(dim.id, '12').ok).toBe(true);
    expect(pointXY(t.inputs(), l.start as string)[0]).toBeCloseTo(12, 9);
    expect(t.session.setDimension(dim.id, '15').ok).toBe(true);
    expect(pointXY(t.inputs(), l.start as string)[1]).toBeCloseTo(0, 9);
    expect(readsClean(t.editor)).toBe(true);
  });

  it.each([
    ['X', 'line first', [60, 0]],
    ['Y', 'line first', [0, 60]],
    ['X', 'axis first', [60, 0]],
    ['Y', 'axis first', [0, 60]],
  ] as const)("dimensions a line's angle to the sketch %s axis (%s), and the angle drives it", (_, order, axisAt) => {
    const t = openTestSession(gcs);
    const l = line(t, [10, 20], [40, 35]);
    t.session.setTool('dimension');
    const picks: (readonly [number, number])[] = [axisAt, [25, 27.5]];
    if (order === 'line first') picks.reverse();
    for (const p of picks) t.click(...p);
    t.click(50, 50);
    expect(t.session.getState().message).toBeNull();
    const dim = lastConstraint(t);
    expect(dim.kind).toBe('angle');
    t.session.clearEditing();
    expect(t.session.setDimension(dim.id as string, '30').ok).toBe(true);
    const inputs = t.inputs();
    const [a, b] = [pointXY(inputs, l.start as string), pointXY(inputs, l.end as string)];
    const turn = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    // 30° from the X axis, or from the Y axis: 60° or 120° from X.
    expect(
      axisAt[1] === 0
        ? [30, 150].some((x) => Math.abs(Math.abs(turn) - x) < 1e-6)
        : [60, 120].some((x) => Math.abs(Math.abs(turn) - x) < 1e-6),
    ).toBe(true);
    expect(readsClean(t.editor)).toBe(true);
  });
});

describe('editing dimensions', () => {
  it('writes the expression, solves and commits; undo restores', () => {
    const t = openTestSession(gcs);
    const l = line(t, [10, 10], [40, 10]);
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 0);
    const dim = lastConstraint(t);
    const before = t.editor.save();

    const result = t.session.setDimension(dim.id as string, '45 mm');
    expect(result.ok).toBe(true);
    expect(length(t.inputs(), l)).toBeCloseTo(45, 9);
    expect(lastConstraint(t)).toMatchObject({
      solved: 45,
      value: { id: (dim.value as Json).id, name: 'd1', def: { expr: { text: '45 mm' } } },
    });
    expect(t.session.labels()[0]?.text).toBe('45 mm');
    expect(t.editor.store.undoLabel()).toBe('Edit dimension');
    expect(readsClean(t.editor)).toBe(true);
    t.editor.undo();
    expect(t.editor.save()).toBe(before);
    expect(length(t.inputs(), l)).toBeCloseTo(30, 9);
  });

  it('binds parameters and other dimensions by name', () => {
    const t = openTestSession(gcs);
    const a = line(t, [10, 10], [40, 10]);
    const b = line(t, [10, 30], [30, 30]);
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 0);
    const first = lastConstraint(t);
    t.click(20, 30);
    t.click(20, 40);
    const second = lastConstraint(t);
    expect(t.session.setDimension(first.id as string, 'width + gap').ok).toBe(true);
    expect(length(t.inputs(), a)).toBeCloseTo(45, 9);
    expect(t.session.setDimension(second.id as string, 'd1 / 3').ok).toBe(true);
    expect(length(t.inputs(), b)).toBeCloseTo(15, 9);
    expect((lastConstraint(t).value as Json).def).toMatchObject({
      expr: { text: 'd1 / 3', refs: { d1: { value: { id: (first.value as Json).id } } } },
    });
    // Changing the first moves the second, which depends on it.
    expect(t.session.setDimension(first.id as string, '60 mm').ok).toBe(true);
    expect(length(t.inputs(), b)).toBeCloseTo(20, 9);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('writes the unit after a bare number added to a length, and leaves a factor a ratio', () => {
    const t = openTestSession(gcs);
    const a = line(t, [10, 10], [40, 10]);
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 0);
    const dim = lastConstraint(t);
    expect(t.session.setDimension(dim.id as string, 'width*2-0.2').ok).toBe(true);
    expect(length(t.inputs(), a)).toBeCloseTo(79.8, 9);
    expect(((lastConstraint(t).value as Json).def as Json).expr).toMatchObject({ text: 'width * 2 - 0.2 mm' });
    expect(readsClean(t.editor)).toBe(true);
  });

  it('refuses text it cannot bind, a length of nothing, and a value the sketch cannot meet, changing nothing', () => {
    const t = openTestSession(gcs);
    t.session.setTool('line');
    t.click(10, 10);
    t.click(30, 10);
    t.click(20, 25);
    t.click(10.2, 10.1);
    const sides = rowsOf(t.inputs(), 'curves');
    t.session.setTool('dimension');
    const dims: string[] = [];
    for (const [s, at] of [
      [sides[0], [20, 5]],
      [sides[1], [30, 20]],
    ] as const) {
      const [p, q] = [pointXY(t.inputs(), s?.start as string), pointXY(t.inputs(), s?.end as string)];
      t.click((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      t.click(...at);
      dims.push(lastConstraint(t).id as string);
    }
    expect(t.session.setDimension(dims[0] as string, '20 mm').ok).toBe(true);
    expect(t.session.setDimension(dims[1] as string, '20 mm').ok).toBe(true);
    const before = t.editor.save();
    expect(t.session.setDimension(dims[0] as string, 'depth * 2')).toMatchObject({
      ok: false,
      error: { message: 'Distance: depth is not a parameter or named value here' },
    });
    expect(t.session.setDimension(dims[0] as string, '0 mm')).toMatchObject({
      ok: false,
      error: { message: 'A length is more than 0 mm' },
    });
    expect(t.session.setDimension(dims[0] as string, '30 deg').ok).toBe(false);
    // The third side would have to be longer than the other two together.
    t.click(15, 17.5);
    // Its label beside the Y axis, not on it: a click on the axis would take the angle to it.
    t.click(3, 20);
    const third = lastConstraint(t).id as string;
    const withThird = t.editor.save();
    const refused = t.session.setDimension(third, '50 mm');
    expect(refused.ok).toBe(false);
    expect(t.session.getState().message).toBe(refused.ok ? '' : refused.error.message);
    expect(t.editor.save()).toBe(withThird);
    expect(before).not.toBe(withThird);
  });
});

describe('dimensions over measured values', () => {
  it('leaves a value read from a measure to the solve, not to the length check', () => {
    const { doc, part, feature, t: d } = sketchDocument();
    const row = (doc.parts as Json[]).find((p) => p.id === part) as Json;
    const measured = {
      id: d.id('val'),
      name: 'm1',
      def: { measure: { kind: 'area', of: [{ standard: { name: 'xy' } }] } },
    };
    const measure = {
      id: d.id('feat'),
      type: 'core.measure',
      typeVersion: 1,
      name: 'Measure 1',
      suppressed: d.flag(false),
      frozen: { live: {} },
      command: { alone: {} },
      inputs: { values: [measured] },
    };
    (row.timeline as Json[]).unshift(measure);
    const t = openTestSession(gcs, doc, part, feature);
    line(t, [10, 10], [40, 10]);
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 20);
    const dim = lastConstraint(t);
    const before = t.editor.save();
    const result = t.session.setDimension(dim.id as string, 'm1 / 1 mm');
    // Here the measure has no result, so the solve, not the length check, refuses it.
    expect(result.ok).toBe(false);
    expect(t.session.getState().message).not.toBe('A length is more than 0 mm');
    expect(t.editor.save()).toBe(before);
  });
});

describe('formatting', () => {
  it('rounds labels to hundredths and new values to thousandths', () => {
    expect(formatNumber(12.3456)).toBe('12.35');
    expect(formatNumber(-0.001)).toBe('0');
    expect(valueText(12.34567, false)).toBe('12.346 mm');
    expect(valueText(30, true)).toBe('30 deg');
  });

  it('shows a plain number in the field without the unit beside it', () => {
    expect(fieldText('12.5 mm', 'mm')).toBe('12.5');
    expect(fieldText('-30 deg', 'deg')).toBe('-30');
    expect(fieldText('2 in', 'mm')).toBe('2 in');
    expect(fieldText('d1 * 2', 'mm')).toBe('d1 * 2');
  });
});
