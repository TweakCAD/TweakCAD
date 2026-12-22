import type { GcsWrapper } from '@salusoft89/planegcs';
import { beforeAll, describe, expect, it } from 'vitest';
import { base32Encode } from '@tweakcad/format';
import { RowMaker, curveOperand, pointOperand, standardOperand, type Json } from './rows';
import { openTestSession, pointXY, readsClean, rowsOf, type TestSession } from './testKit';
import { loadTestSolver } from './testSetup';

let gcs: GcsWrapper;
beforeAll(async () => {
  gcs = await loadTestSolver();
});

const kinds = (inputs: Json, table: string) => rowsOf(inputs, table).map((r) => r.kind as string);
const xy = (inputs: Json, id: unknown) => pointXY(inputs, id as string);
const near2 = (p: readonly number[], q: readonly number[]) =>
  Math.hypot((p[0] as number) - (q[0] as number), (p[1] as number) - (q[1] as number)) < 1e-6;

function line(t: TestSession, a: [number, number], b: [number, number]): Json {
  t.session.setTool('line');
  t.click(...a);
  t.click(...b);
  t.key('Escape');
  return rowsOf(t.inputs(), 'curves').at(-1) as Json;
}

function rectangle(t: TestSession, a: [number, number], b: [number, number]): Json[] {
  t.session.setTool('rectangle');
  t.click(...a);
  t.click(...b);
  return rowsOf(t.inputs(), 'curves').slice(-4);
}

/** Uses a tool by clicks (and `then`, as the Offset dialog's OK); checks one command, a clean document, and undo and redo restoring it. */
function use(
  t: TestSession,
  tool: Parameters<TestSession['session']['setTool']>[0],
  clicks: [number, number][],
  then?: () => void,
): Json {
  t.session.setTool(tool);
  const before = t.editor.save();
  for (const c of clicks) {
    t.move(...c);
    t.click(...c);
  }
  then?.();
  const message = t.session.getState().message;
  expect(message, message ?? '').toBeNull();
  expect(readsClean(t.editor)).toBe(true);
  const after = t.editor.save();
  expect(after).not.toBe(before);
  t.editor.undo();
  expect(t.editor.save()).toBe(before);
  t.editor.redo();
  expect(t.editor.save()).toBe(after);
  return t.inputs();
}

describe('trim', () => {
  it('cuts a line back to the lines crossing it, keeping the pieces made from it and retiring it', () => {
    const t = openTestSession(gcs);
    const long = line(t, [2, 10], [40, 10]);
    line(t, [10, 3], [10, 20]);
    line(t, [30, 3], [30, 20]);
    const inputs = use(t, 'trim', [[20, 10]]);
    const pieces = rowsOf(inputs, 'curves').filter((c) => (c.origin as Json).from !== undefined);
    expect(pieces).toHaveLength(2);
    expect(pieces.every((p) => ((p.origin as Json).from as Json).id === long.id)).toBe(true);
    expect(rowsOf(inputs, 'retired').map((r) => [r.id, Object.keys(r.fate as Json)[0]])).toEqual([[long.id, 'split']]);
    expect(xy(inputs, pieces[0]?.end)[0]).toBeCloseTo(10, 9);
    expect(xy(inputs, pieces[1]?.start)[0]).toBeCloseTo(30, 9);
    // The long line's horizontal holds both pieces.
    const horizontal = rowsOf(inputs, 'constraints').filter((c) => c.kind === 'horizontal');
    expect(horizontal.map((c) => ((c.of as Json).curve as Json).id).sort()).toEqual(pieces.map((p) => p.id).sort());
    // The cut ends are held on the crossing lines.
    expect(kinds(inputs, 'constraints').filter((k) => k === 'pointOnCurve')).toHaveLength(2);
  });

  it('keeps a trimmed-off corner that a circle is centred on and dimensions measure to, held on both lines', () => {
    const t = openTestSession(gcs);
    const [top, right] = rectangle(t, [0, 0], [70, 25]).filter((l) => {
      const [a, b] = [xy(t.inputs(), l.start), xy(t.inputs(), l.end)];
      return (a[1] === 25 && b[1] === 25) || (a[0] === 70 && b[0] === 70);
    }) as [Json, Json];
    t.session.setTool('dimension');
    t.click(35, 25);
    t.click(35, 30);
    t.click(70, 12.5);
    t.click(76, 12.5);
    // A circle centred on the top right corner, its diameter dimensioned.
    t.session.setTool('circle');
    t.click(70, 25);
    t.click(73, 29);
    t.session.setTool('dimension');
    t.click(66.5, 28.5);
    t.click(60, 34);
    expect(t.session.getState().dof).toBe(0);
    const corner = [top.start, top.end].find((p) => near2(xy(t.inputs(), p), [70, 25])) as string;
    // The circle's outer three quarters, then the two edge stubs inside it.
    use(t, 'trim', [[73.5, 28.5]]);
    use(t, 'trim', [[68, 25]]);
    const inputs = use(t, 'trim', [[70, 22]]);
    expect(t.session.getState().dof).toBe(0);
    // The corner is the arc's centre still, held where the trimmed lines would meet.
    const pieces = rowsOf(inputs, 'curves').filter((c) =>
      [top.id, right.id].includes(((c.origin as Json).from as Json | undefined)?.id as string),
    );
    const held = rowsOf(inputs, 'constraints').filter(
      (c) => c.kind === 'pointOnCurve' && ((c.point as Json).point as Json).id === corner,
    );
    expect(held.map((c) => ((c.curve as Json).curve as Json).id).sort()).toEqual(pieces.map((p) => p.id).sort());
    expect(near2(xy(inputs, corner), [70, 25])).toBe(true);
  });

  it('refuses a click right on a crossing, which is neither side of it', () => {
    const t = openTestSession(gcs);
    line(t, [10, 20], [30, 20]);
    line(t, [20, 10], [20, 30]);
    const before = t.editor.save();
    t.session.setTool('trim');
    t.move(20, 20);
    t.click(20, 20);
    expect(t.session.getState().message).toBe('Click the part of the curve to remove, beside the crossing');
    expect(t.editor.save()).toBe(before);
  });

  it('deletes a curve nothing crosses, and trims a circle to an arc', () => {
    const t = openTestSession(gcs);
    line(t, [0.01, 50], [20, 50]);
    let inputs = use(t, 'trim', [[10, 50]]);
    expect(rowsOf(inputs, 'curves')).toHaveLength(0);
    t.session.setTool('circle');
    t.click(20, 20);
    t.click(30, 20);
    line(t, [10, 20], [30, 20]);
    inputs = use(t, 'trim', [[20, 30]]);
    const arc = rowsOf(inputs, 'curves').find((c) => c.kind === 'arc') as Json;
    expect(arc).toBeDefined();
    // The lower half is left: counter-clockwise from the left crossing to the right.
    expect(xy(inputs, arc.start)[0]).toBeCloseTo(10, 6);
    expect(xy(inputs, arc.end)[0]).toBeCloseTo(30, 6);
  });
});

describe('extend', () => {
  it('moves a free end of a line to the line it meets, held there', () => {
    const t = openTestSession(gcs);
    const short = line(t, [0.01, 10], [20, 10]);
    line(t, [30, 0.01], [30, 20]);
    const inputs = use(t, 'extend', [[19, 10]]);
    expect(xy(inputs, short.end)[0]).toBeCloseTo(30, 9);
    expect(kinds(inputs, 'constraints')).toContain('pointOnCurve');
  });

  it('refuses an end joined to another curve', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [30, 20]);
    t.session.setTool('extend');
    t.click(29, 10);
    expect(t.session.getState().message).toBe('That end is joined to another curve');
  });
});

describe('fillet', () => {
  it('rounds a rectangle corner with a tangent arc and a radius dimension', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setSettings({ fillet: 4 });
    const inputs = use(t, 'fillet', [[40, 10]]);
    const arc = rowsOf(inputs, 'curves').find((c) => c.kind === 'arc') as Json;
    expect(arc).toBeDefined();
    const c = xy(inputs, arc.center);
    expect(c[0]).toBeCloseTo(36, 6);
    expect(c[1]).toBeCloseTo(14, 6);
    const constraints = kinds(inputs, 'constraints');
    expect(constraints.filter((k) => k === 'tangent')).toHaveLength(2);
    expect(constraints).toContain('radius');
    // The corner point is gone.
    expect(rowsOf(inputs, 'points').some((p) => p.x === 40 && p.y === 10)).toBe(false);
    expect(t.session.labels().map((l) => l.text)).toContain('R 4 mm');
  });

  it('takes its radius as an expression over a parameter, linked, and refuses a radius that does not bind', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setTool('fillet');
    // `width` is the part's parameter, 40 mm.
    expect(t.session.setLength('fillet', 'width * 0.1').ok).toBe(true);
    t.click(40, 10);
    const radius = rowsOf(t.inputs(), 'constraints').find((c) => c.kind === 'radius') as Json;
    expect((radius.value as Json).def).toMatchObject({
      expr: { text: 'width * 0.1', refs: { width: expect.any(Object) } },
    });
    expect(radius.solved).toBeCloseTo(4, 9);
    // What does not bind is refused in words, at the field and at the click; no fillet at an earlier radius.
    const typo = t.session.setLength('fillet', 'widht * 0.1');
    expect(typo.ok).toBe(false);
    expect(t.session.getState().lengths.fillet).toEqual({ error: 'widht is not a parameter or named value here' });
    const before = t.editor.save();
    t.click(10, 30);
    expect(t.session.getState().message).toBe('Radius: widht is not a parameter or named value here');
    expect(t.editor.save()).toBe(before);
    expect(t.session.setLength('fillet', '0').ok).toBe(false);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('rounds a centre rectangle corner its construction diagonal also ends at, keeping the diagonal at the sharp corner', () => {
    const t = openTestSession(gcs);
    t.session.setTool('centerRectangle');
    t.click(25, 20);
    t.click(40, 30);
    const dof = t.session.getState().dof;
    const diagonal = rowsOf(t.inputs(), 'curves').find(
      (c) =>
        c.kind === 'line' &&
        (c.construction as Json).def !== undefined &&
        JSON.stringify(c.construction).includes('true'),
    ) as Json;
    expect(diagonal).toBeDefined();
    t.session.setSettings({ fillet: 4 });
    const inputs = use(t, 'fillet', [[40, 30]]);
    expect(kinds(inputs, 'curves')).toContain('arc');
    // The diagonal still ends where the two lines would meet, and nothing came loose.
    const kept = rowsOf(inputs, 'curves').find((c) => c.id === diagonal.id) as Json;
    const end = [kept.start, kept.end].map((p) => xy(inputs, p)).find((p) => p[0] > 30) as [number, number];
    expect(end[0]).toBeCloseTo(40, 6);
    expect(end[1]).toBeCloseTo(30, 6);
    expect(t.session.getState().dof).toBe(dof);
  });

  it.each([
    ['Symmetric about the X axis', 'symmetric'],
    ['Coincident with the origin', 'origin'],
    ['on the Y axis', 'onAxis'],
    ['at the middle of a line', 'midpoint'],
  ] as const)('rounds corners whose points are held %s, the constraint kept on the sharp corner', (_, held) => {
    const t = openTestSession(gcs);
    t.session.setTool('rectangle');
    t.click(-20, -12);
    t.click(25, 12);
    const corners = rowsOf(t.inputs(), 'points').map((p) => p.id as string);
    const at = (id: string) => xy(t.inputs(), id);
    const topRight = corners.find((id) => at(id)[0] > 0 && at(id)[1] > 0) as string;
    const bottomRight = corners.find((id) => at(id)[0] > 0 && at(id)[1] < 0) as string;
    const topLeft = corners.find((id) => at(id)[0] < 0 && at(id)[1] > 0) as string;
    const constrain = (kind: Parameters<typeof t.session.applyConstraint>[0], ids: string[]) => {
      t.session.select(ids);
      const r = t.session.applyConstraint(kind);
      expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
    };
    if (held === 'symmetric') constrain('symmetric', [topRight, bottomRight, 'std:x']);
    if (held === 'origin') constrain('coincident', [topLeft, 'std:origin']);
    if (held === 'onAxis') constrain('coincident', [topLeft, 'std:y']);
    if (held === 'midpoint') {
      const guide = line(t, [-40, 30], [10, -45]);
      constrain('midpoint', [topLeft, guide.id as string]);
    }
    const kinds = () => rowsOf(t.inputs(), 'constraints').map((c) => c.kind as string);
    const before = kinds().filter((k) => k !== 'pointOnCurve');
    const dof = t.session.getState().dof;
    t.session.setSettings({ fillet: 2 });
    for (const id of [topRight, bottomRight, topLeft]) {
      const [x, y] = at(id);
      use(t, 'fillet', [[x, y]]);
    }
    // The constraint stays, on the sharp corner, and the sketch is as defined as before.
    expect(kinds().filter((k) => k !== 'pointOnCurve' && k !== 'tangent' && k !== 'radius')).toEqual(before);
    expect(rowsOf(t.inputs(), 'curves').filter((c) => c.kind === 'arc')).toHaveLength(3);
    expect(t.session.getState().dof).toBe(dof);
  });

  it.each([
    ['rectangle', [10, 10], [40, 30]],
    ['centerRectangle', [25, 20], [40, 30]],
  ] as const)(
    "keeps a %s's edge dimensions when its four corners are rounded, measured to the sharp corners",
    (tool, a, b) => {
      const t = openTestSession(gcs);
      t.session.setTool(tool);
      t.click(...a);
      t.click(...b);
      for (const [edge, label] of [
        [
          [25, 30],
          [25, 36],
        ],
        [
          [40, 20],
          [46, 20],
        ],
      ] as const) {
        t.session.setTool('dimension');
        t.click(...edge);
        t.click(...label);
        t.key('Escape');
      }
      const dimensions = () => rowsOf(t.inputs(), 'constraints').filter((c) => c.kind === 'distance');
      const before = dimensions();
      expect(before).toHaveLength(2);
      const dof = t.session.getState().dof;
      t.session.setSettings({ fillet: 4 });
      const corners = [
        [40, 30],
        [10, 30],
        [10, 10],
        [40, 10],
      ] as const;
      let inputs = t.inputs();
      for (const corner of corners) inputs = use(t, 'fillet', [[...corner]]);
      // Both dimensions stay on their points, and the sketch is as defined as before.
      expect(dimensions()).toEqual(before);
      expect(t.session.getState().dof).toBe(dof);
      expect(rowsOf(inputs, 'curves').filter((c) => c.kind === 'arc')).toHaveLength(4);
      // Each corner a dimension measures to is a sharp corner where it was, held on both lines' extensions.
      const measured = new Set(before.flatMap((d) => [d.a, d.b].map((o) => ((o as Json).point as Json).id)));
      expect(measured.size).toBe(3);
      for (const id of measured) {
        expect(corners.some((corner) => near2(xy(inputs, id), corner))).toBe(true);
        const held = rowsOf(inputs, 'constraints').filter(
          (c) => c.kind === 'pointOnCurve' && ((c.point as Json).point as Json).id === id,
        );
        expect(held).toHaveLength(2);
      }
      // A corner nothing holds goes, as before.
      if (tool === 'rectangle')
        expect(rowsOf(inputs, 'points').some((p) => near2(xy(inputs, p.id), [10, 10]))).toBe(false);
    },
  );

  it('takes two lines in turn', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setTool('fillet');
    t.click(25, 10);
    expect(t.session.getState().prompt).toBe('Click the second line');
    t.click(40, 20);
    expect(t.session.getState().message).toBeNull();
    expect(kinds(t.inputs(), 'curves')).toContain('arc');
  });
});

/** The Offset dialog's OK, by Enter. */
const ok = (t: TestSession) => () => {
  expect(t.key('Enter')).toBe(true);
};

/** How many shapes the session draws in the preview colour. */
function previewLines(t: TestSession): number {
  let n = 0;
  t.host.group.traverse((o) => {
    const color = (o as { material?: { color?: { getHex(): number } } }).material?.color;
    if (color?.getHex() === 0x22c55e) n++;
  });
  return n;
}

/** Offsets the chain under `at` by `distance` to that side; OK is refused, nothing written, and the message given. */
function refusedOffset(t: TestSession, at: [number, number], distance: number): string | null {
  t.session.setSettings({ offset: distance });
  t.session.setTool('offset');
  t.move(...at);
  t.click(...at);
  const before = t.editor.save();
  expect(t.session.confirmOffset().ok).toBe(false);
  expect(t.editor.save()).toBe(before);
  return t.session.getState().message;
}

describe('offset', () => {
  it('offsets a rectangle outward into a rectangle, held by offsets sharing one distance', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setSettings({ offset: 2 });
    const inputs = use(t, 'offset', [[25, 9.6]], ok(t));
    const lines = rowsOf(inputs, 'curves').filter((c) => c.kind === 'line');
    expect(lines).toHaveLength(8);
    const offsets = rowsOf(inputs, 'constraints').filter((c) => c.kind === 'offset');
    expect(offsets).toHaveLength(4);
    const copies = lines.slice(4);
    const xs = copies.flatMap((l) => [xy(inputs, l.start)[0], xy(inputs, l.end)[0]]);
    expect(Math.min(...xs)).toBeCloseTo(8, 6);
    expect(Math.max(...xs)).toBeCloseTo(42, 6);
    // One label edits the distance of every copy.
    const label = t.session.labels().find((l) => l.text === '2 mm');
    expect(label).toBeDefined();
    const result = t.session.setDimension(label?.id as string, '3');
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    const after = t.inputs();
    const all = rowsOf(after, 'curves').filter((c) => c.kind === 'line');
    const span = (list: Json[]) => {
      const xs2 = list.flatMap((l) => [xy(after, l.start)[0], xy(after, l.end)[0]]);
      return Math.max(...xs2) - Math.min(...xs2);
    };
    expect(span(all.slice(4)) - span(all.slice(0, 4))).toBeCloseTo(6, 6);
  });

  it('offsets a chain of lines and arcs meeting smoothly, and the copy follows the distance', () => {
    const t = openTestSession(gcs);
    t.session.setTool('slot');
    t.click(10, 10);
    t.click(40, 10);
    t.click(25, 15);
    t.session.setSettings({ offset: 2 });
    const inputs = use(t, 'offset', [[25, 15.4]], ok(t));
    const arcs = rowsOf(inputs, 'curves').filter((c) => c.kind === 'arc');
    expect(arcs).toHaveLength(4);
    const radius = (arc: Json, rows: Json) => {
      const [c, s] = [xy(rows, arc.center), xy(rows, arc.start)];
      return Math.hypot(s[0] - c[0], s[1] - c[1]);
    };
    expect(radius(arcs[2] as Json, inputs)).toBeCloseTo(7, 6);
    const label = t.session.labels().find((l) => l.text === '2 mm');
    const result = t.session.setDimension(label?.id as string, '3');
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    const after = t.inputs();
    const copies = rowsOf(after, 'curves')
      .filter((c) => c.kind === 'arc')
      .slice(2);
    for (const a of copies)
      expect(
        radius(a, after) - radius(rowsOf(after, 'curves').filter((c) => c.kind === 'arc')[0] as Json, after),
      ).toBeCloseTo(3, 6);
  });

  it('offsets a rectangle with a filleted corner', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setSettings({ fillet: 4, offset: 2 });
    use(t, 'fillet', [[40, 10]]);
    const inputs = use(t, 'offset', [[25, 9.6]], ok(t));
    expect(rowsOf(inputs, 'curves').filter((c) => c.kind === 'arc')).toHaveLength(2);
    expect(t.session.getState().dof).not.toBeNull();
  });

  it('offsets every side of a centre rectangle, past the corners its construction diagonal ends at', () => {
    const t = openTestSession(gcs);
    t.session.setTool('centerRectangle');
    t.click(25, 20);
    t.click(40, 30);
    t.session.setSettings({ offset: 2 });
    const inputs = use(t, 'offset', [[9.6, 20]], ok(t));
    expect(kinds(inputs, 'constraints').filter((k) => k === 'offset')).toHaveLength(4);
    const copies = rowsOf(inputs, 'curves').slice(-4);
    const xs = copies.flatMap((l) => [xy(inputs, l.start)[0], xy(inputs, l.end)[0]]);
    const ys = copies.flatMap((l) => [xy(inputs, l.start)[1], xy(inputs, l.end)[1]]);
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([expect.closeTo(8, 6), expect.closeTo(42, 6)]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([expect.closeTo(8, 6), expect.closeTo(32, 6)]);
  });

  it('offsets a closed outline whose corners construction lines also end at, and a construction curve alone', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    // Two construction lines end at each bottom corner, as a star's tips share its construction pentagon.
    t.session.setConstructionMode(true);
    t.session.setTool('line');
    for (const p of [
      [10, 10],
      [25, 0],
      [40, 10],
      [25, 45],
      [10, 10],
    ] as [number, number][])
      t.click(...p);
    t.key('Escape');
    t.session.setConstructionMode(false);
    const drawn = rowsOf(t.inputs(), 'curves').length;
    t.session.setSettings({ offset: 2 });
    let inputs = use(t, 'offset', [[25, 9.6]], ok(t));
    expect(kinds(inputs, 'constraints').filter((k) => k === 'offset')).toHaveLength(4);
    expect(rowsOf(inputs, 'curves')).toHaveLength(drawn + 4);
    t.editor.undo();
    // A construction line clicked: the construction chain, which the outline's sides don't part or join.
    inputs = use(t, 'offset', [[17.5, 4.6]], ok(t));
    const copies = rowsOf(inputs, 'curves').slice(drawn);
    expect(copies).toHaveLength(4);
    expect(copies.every((c) => JSON.stringify(c.construction).includes('true'))).toBe(true);
  });

  it('offsets a circle inward', () => {
    const t = openTestSession(gcs);
    t.session.setTool('circle');
    t.click(20, 20);
    t.click(30, 20);
    t.session.setSettings({ offset: 3 });
    const inputs = use(t, 'offset', [[29.6, 20]], ok(t));
    const circles = rowsOf(inputs, 'curves').filter((c) => c.kind === 'circle');
    expect(circles.map((c) => c.radius)).toEqual([10, 7]);
  });

  it('shows one offset glyph and browser row for the chain, and deletes it as one', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setSettings({ offset: 2 });
    use(t, 'offset', [[25, 9.6]], ok(t));
    expect(kinds(t.inputs(), 'constraints').filter((k) => k === 'offset')).toHaveLength(4);
    const glyphs = t.session.glyphs().filter((g) => g.kind === 'offset');
    expect(glyphs).toHaveLength(1);
    expect(t.session.browse().constraints.filter((r) => r.kind === 'offset')).toHaveLength(1);
    const copy = rowsOf(t.inputs(), 'curves')[6] as Json;
    t.session.select([copy.id as string]);
    expect(t.session.getState().selected[0]?.constraints.filter((c) => c.kind === 'offset')).toEqual([
      { id: glyphs[0]?.id, kind: 'offset' },
    ]);
    t.session.select([glyphs[0]?.id as string]);
    expect(t.session.deleteSelection().ok).toBe(true);
    expect(kinds(t.inputs(), 'constraints').filter((k) => k === 'offset')).toEqual([]);
    expect(rowsOf(t.inputs(), 'curves').filter((c) => c.kind === 'line')).toHaveLength(8);
  });

  it('opens on the curve clicked, previewing its copies and writing nothing until OK, and Cancel writes nothing', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setTool('offset');
    const before = t.editor.save();
    t.move(25, 9.6);
    const shown = previewLines(t);
    t.click(25, 9.6);
    expect(t.editor.save()).toBe(before);
    expect(t.session.getState()).toMatchObject({
      tool: 'offset',
      offsetCurve: rowsOf(t.inputs(), 'curves')[0]?.id,
      prompt: 'Set the distance, then OK',
    });
    expect(previewLines(t) - shown).toBe(4);
    t.key('Escape');
    expect(t.session.getState().offsetCurve).toBeNull();
    expect(t.editor.save()).toBe(before);
    t.click(25, 9.6);
    t.session.setTool('select');
    expect(t.editor.save()).toBe(before);
  });

  it('takes its distance as an expression over a parameter, and refuses OK on one that does not bind', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    t.session.setTool('offset');
    t.click(25, 9.6);
    expect(t.session.setLength('offset', 'widht / 8').ok).toBe(false);
    const before = t.editor.save();
    expect(t.session.confirmOffset()).toMatchObject({ ok: false });
    expect(t.session.getState().message).toBe('Distance: widht is not a parameter or named value here');
    expect(t.editor.save()).toBe(before);
    expect(t.session.setLength('offset', 'width / 8').ok).toBe(true);
    expect(t.session.confirmOffset().ok).toBe(true);
    const offset = rowsOf(t.inputs(), 'constraints').find((c) => c.kind === 'offset') as Json;
    expect((offset.distance as Json).def).toMatchObject({
      expr: { text: 'width / 8', refs: { width: expect.any(Object) } },
    });
  });

  it('flips to the other side, and offsets both sides with Two sides and Symmetric', () => {
    const t = openTestSession(gcs);
    rectangle(t, [10, 10], [40, 30]);
    const span = (inputs: Json, from: number) => {
      const xs = rowsOf(inputs, 'curves')
        .filter((c) => c.kind === 'line')
        .slice(from, from + 4)
        .flatMap((l) => [xy(inputs, l.start)[0], xy(inputs, l.end)[0]]);
      return [Math.min(...xs), Math.max(...xs)];
    };
    // Clicked outside, flipped: the copy goes inside.
    t.session.setSettings({ offset: 2 });
    let inputs = use(t, 'offset', [[25, 9.6]], () => {
      t.session.flipOffset();
      ok(t)();
    });
    expect(span(inputs, 4)[0]).toBeCloseTo(12, 6);
    expect(span(inputs, 4)[1]).toBeCloseTo(38, 6);
    t.editor.undo();
    // Two sides: a distance each side, each named.
    t.session.setSettings({ offsetDirection: 'two', offset: 2, offset2: 3 });
    inputs = use(t, 'offset', [[25, 9.6]], ok(t));
    expect(span(inputs, 4)).toEqual([expect.closeTo(8, 6), expect.closeTo(42, 6)]);
    expect(span(inputs, 8)).toEqual([expect.closeTo(13, 6), expect.closeTo(37, 6)]);
    expect(
      t.session
        .labels()
        .map((l) => l.text)
        .sort(),
    ).toEqual(['2 mm', '3 mm']);
    t.editor.undo();
    // Symmetric: one distance both sides, one label driving both.
    t.session.setSettings({ offsetDirection: 'symmetric', offset: 2 });
    inputs = use(t, 'offset', [[25, 9.6]], ok(t));
    expect(span(inputs, 4)).toEqual([expect.closeTo(8, 6), expect.closeTo(42, 6)]);
    expect(span(inputs, 8)).toEqual([expect.closeTo(12, 6), expect.closeTo(38, 6)]);
    const labels = t.session.labels();
    expect(labels.map((l) => l.text)).toEqual(['2 mm']);
    expect(t.session.setDimension(labels[0]?.id as string, '4').ok).toBe(true);
    const after = t.inputs();
    const width = (from: number) => (span(after, from)[1] as number) - (span(after, from)[0] as number);
    expect(width(4) - width(0)).toBeCloseTo(8, 6);
    expect(width(0) - width(8)).toBeCloseTo(8, 6);
  });

  describe('a heart: two lobe arcs meeting at a dip, lines down to a cusp, fully defined', () => {
    let made = 0;
    const m = new RowMaker((kind) => {
      const bytes = new Uint8Array(16);
      bytes[0] = 0xde;
      new DataView(bytes.buffer).setUint32(12, ++made);
      return `${kind}_${base32Encode(bytes)}`;
    });
    const P = (row: Json) => pointOperand(row.id as string);
    const C = (row: Json) => curveOperand(row.id as string);

    /** Lobes of radius 8 about (±7, 0), meeting at the dip (0, 3.873) on the y axis; the cusp at (0, -14). */
    function heart() {
      const [cusp, left, right, dip] = [m.point(0, -14), m.point(-7, 0), m.point(7, 0), m.point(0, Math.sqrt(15))];
      const [t1, t2] = [
        m.point(-11.321656707233696, -6.73225692504542),
        m.point(11.321656707233696, -6.73225692504542),
      ];
      const line1 = m.line(cusp.id as string, t1.id as string);
      // Counter-clockwise from the dip over the left lobe, and from the right lobe's foot over to the dip.
      const lobe1 = m.arc(left.id as string, dip.id as string, t1.id as string);
      const lobe2 = m.arc(right.id as string, t2.id as string, dip.id as string);
      const line2 = m.line(t2.id as string, cusp.id as string);
      const tangent = (a: Json, b: Json) => {
        const row = m.geometric('tangent', { a: C(a), b: C(b) });
        row.internal = m.flag(false);
        return row;
      };
      const rows = {
        points: [cusp, left, right, dip, t1, t2],
        curves: [line1, lobe1, lobe2, line2],
        constraints: [
          ...[cusp, left, right].map((p) => m.geometric('fixed', { point: P(p) })),
          ...[lobe1, lobe2].map((a) => m.dimension('radius', { curve: C(a) }, m.value('8 mm'), 8)),
          tangent(line1, lobe1),
          tangent(lobe2, line2),
        ],
      };
      const t = openTestSession(gcs);
      expect(t.session.insert({ label: 'Draw', add: rows }).ok).toBe(true);
      expect(t.session.getState().dof).toBe(0);
      return { t, dip: dip.id as string };
    }

    const radius = (inputs: Json, arc: Json) => {
      const [c, s] = [xy(inputs, arc.center), xy(inputs, arc.start)];
      return Math.hypot(s[0] - c[0], s[1] - c[1]);
    };

    it('offsets inward past where the shrunk lobes part, joining them round the dip with an arc of the distance', () => {
      const { t, dip } = heart();
      const corner = xy(t.inputs(), dip);
      t.session.setSettings({ offset: 2.5 });
      // Just inside the left line.
      const inputs = use(t, 'offset', [[-5.44, -10.03]], ok(t));
      const curves = rowsOf(inputs, 'curves');
      expect(curves).toHaveLength(9);
      const [lobe1, lobe2, join] = curves.filter((c) => c.kind === 'arc').slice(2) as [Json, Json, Json];
      expect([radius(inputs, lobe1), radius(inputs, lobe2)]).toEqual([expect.closeTo(5.5, 6), expect.closeTo(5.5, 6)]);
      expect(near2(xy(inputs, join.center), corner)).toBe(true);
      expect(radius(inputs, join)).toBeCloseTo(2.5, 6);
      // Counter-clockwise below the dip, inside the heart: from the left copy's end to the right one's start.
      const [s, e] = [xy(inputs, join.start), xy(inputs, join.end)];
      const below = corner[1] - (2.5 * corner[1]) / 8;
      expect(s).toEqual([expect.closeTo(-2.1875, 6), expect.closeTo(below, 6)]);
      expect(e).toEqual([expect.closeTo(2.1875, 6), expect.closeTo(below, 6)]);
      expect(lobe1.start).toBe(join.start);
      expect(lobe2.end).toBe(join.end);
      expect(t.session.getState().dof).toBe(0);
      // The copies and the join follow the distance.
      const label = t.session.labels().find((l) => l.text === '2.5 mm');
      const result = t.session.setDimension(label?.id as string, '3');
      expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
      const after = t.inputs();
      const now = (row: Json) => rowsOf(after, 'curves').find((c) => c.id === row.id) as Json;
      expect([radius(after, now(lobe1)), radius(after, now(lobe2))]).toEqual([
        expect.closeTo(5, 6),
        expect.closeTo(5, 6),
      ]);
      expect(radius(after, now(join))).toBeCloseTo(3, 6);
      expect(near2(xy(after, join.center), corner)).toBe(true);
      expect(t.session.getState().dof).toBe(0);
    });

    it('offsets outward and stays fully defined: every copy follows the distance', () => {
      const { t } = heart();
      t.session.setSettings({ offset: 2.5 });
      const inputs = use(t, 'offset', [[-5.88, -10.71]], ok(t));
      const curves = rowsOf(inputs, 'curves');
      expect(curves).toHaveLength(8);
      const copies = curves.filter((c) => c.kind === 'arc').slice(2);
      for (const arc of copies) expect(radius(inputs, arc)).toBeCloseTo(10.5, 6);
      expect(t.session.getState().dof).toBe(0);
      const label = t.session.labels().find((l) => l.text === '2.5 mm');
      const result = t.session.setDimension(label?.id as string, '3');
      expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
      const after = t.inputs();
      for (const arc of copies)
        expect(radius(after, rowsOf(after, 'curves').find((c) => c.id === arc.id) as Json)).toBeCloseTo(11, 6);
      expect(t.session.getState().dof).toBe(0);
    });

    it('refuses an inward offset so far that a lobe would vanish', () => {
      const { t } = heart();
      expect(refusedOffset(t, [-5.44, -10.03], 8.5)).toBe('That offset is larger than an arc of the chain');
    });
  });

  describe('past the inner side of a corner, where the copies no longer meet', () => {
    let made = 0;
    const m = new RowMaker((kind) => {
      const bytes = new Uint8Array(16);
      bytes[0] = 0xdf;
      new DataView(bytes.buffer).setUint32(12, ++made);
      return `${kind}_${base32Encode(bytes)}`;
    });

    /** Closed chains through (0, 8) and (0, -8): a lens of two radius-10 arcs about (±6, 0), or a D of a line and one of them. */
    function chain(shape: 'lens' | 'D') {
      const [top, bottom, left, right] = [m.point(0, 8), m.point(0, -8), m.point(-6, 0), m.point(6, 0)];
      const bulge = m.arc(left.id as string, bottom.id as string, top.id as string);
      const other =
        shape === 'lens'
          ? m.arc(right.id as string, top.id as string, bottom.id as string)
          : m.line(top.id as string, bottom.id as string);
      const t = openTestSession(gcs);
      expect(
        t.session.insert({ label: 'Draw', add: { points: [top, bottom, left, right], curves: [bulge, other] } }).ok,
      ).toBe(true);
      return t;
    }

    it('meets two arcs inside the lens while their copies still cross, and refuses past that', () => {
      // The copies, radius 10 - d about centres 12 apart, cross while d < 4.
      const t = chain('lens');
      t.session.setSettings({ offset: 3 });
      const inputs = use(t, 'offset', [[-3.5, 0]], ok(t));
      const copies = rowsOf(inputs, 'curves').slice(2);
      expect(copies.map((c) => c.kind)).toEqual(['arc', 'arc']);
      const ends = copies.flatMap((c) => [xy(inputs, c.start), xy(inputs, c.end)]);
      for (const p of ends) expect(near2([Math.abs(p[0]), Math.abs(p[1])], [0, Math.sqrt(13)])).toBe(true);
      t.editor.undo();
      expect(refusedOffset(t, [-3.5, 0], 4.5)).toBe('That chain cannot be offset so far');
    });

    it('meets a line and an arc inside the D while their copies still cross, and refuses past that', () => {
      // The line's copy at x = d meets the arc's, radius 10 - d about (-6, 0), while d < 2.
      const t = chain('D');
      t.session.setSettings({ offset: 1.5 });
      const inputs = use(t, 'offset', [[0.4, 0]], ok(t));
      expect(
        rowsOf(inputs, 'curves')
          .slice(2)
          .map((c) => c.kind)
          .sort(),
      ).toEqual(['arc', 'line']);
      t.editor.undo();
      expect(refusedOffset(t, [0.4, 0], 2.5)).toBe('That chain cannot be offset so far');
    });
  });

  describe('a hexagon with round and sharp corners', () => {
    let made = 0;
    const m = new RowMaker((kind) => {
      const bytes = new Uint8Array(16);
      bytes[0] = 0xe0;
      new DataView(bytes.buffer).setUint32(12, ++made);
      return `${kind}_${base32Encode(bytes)}`;
    });

    /**
     * The hexagon of corners 20 from the origin, the first at (20, 0), every other corner (or every corner)
     * rounded with radius 4 by fillets, its sides tangent to the arcs.
     */
    function hexagon(round: 'alternate' | 'all') {
      const points: Json[] = [];
      const curves: Json[] = [];
      const constraints: Json[] = [];
      const at = (p: readonly number[]) => {
        const row = m.point(p[0] as number, p[1] as number);
        points.push(row);
        return row.id as string;
      };
      const corner = (i: number) => [20 * Math.cos((Math.PI / 3) * i), 20 * Math.sin((Math.PI / 3) * i)];
      // A rounded corner's arc touches the sides 4 / tan 60° from the corner; its centre is 4 inside them.
      const ends = [0, 1, 2, 3, 4, 5].map((i) => {
        const [v, prev, next] = [corner(i), corner(i + 5), corner(i + 1)] as [number[], number[], number[]];
        if (round === 'alternate' && i % 2 === 1) {
          const p = at(v);
          return { into: p, out: p, arc: null as Json | null };
        }
        const unit = (a: number[], b: number[]) => {
          const l = Math.hypot((b[0] as number) - (a[0] as number), (b[1] as number) - (a[1] as number));
          return [((b[0] as number) - (a[0] as number)) / l, ((b[1] as number) - (a[1] as number)) / l] as const;
        };
        const [a, b] = [unit(prev, v), unit(v, next)];
        const t = 4 / Math.tan(Math.PI / 3);
        const into = [(v[0] as number) - a[0] * t, (v[1] as number) - a[1] * t];
        const out = [(v[0] as number) + b[0] * t, (v[1] as number) + b[1] * t];
        const centre = [(into[0] as number) - a[1] * 4, (into[1] as number) + a[0] * 4];
        const [c, s, e] = [at(centre), at(into), at(out)];
        return { into: s, out: e, arc: m.arc(c, s, e) };
      });
      ends.forEach((e, i) => {
        const next = ends[(i + 1) % 6] as (typeof ends)[number];
        if (e.arc) curves.push(e.arc);
        const side = m.line(e.out, next.into);
        curves.push(side);
        for (const arc of [e.arc, next.arc]) {
          if (!arc) continue;
          const row = m.geometric('tangent', { a: curveOperand(side.id as string), b: curveOperand(arc.id as string) });
          row.internal = m.flag(false);
          constraints.push(row);
        }
      });
      const t = openTestSession(gcs);
      expect(t.session.insert({ label: 'Draw', add: { points, curves, constraints } }).ok).toBe(true);
      return { t, count: curves.length };
    }

    /**
     * Each copy's distance from the hexagon: a line's from the side parallel to it, an arc's from the corner that
     * shares its centre.
     */
    function distances(inputs: Json, count: number): number[] {
      const curves = rowsOf(inputs, 'curves');
      const sides = curves.slice(0, count).filter((c) => c.kind === 'line');
      const radius = (arc: Json) => {
        const [o, p] = [xy(inputs, arc.center), xy(inputs, arc.start)];
        return Math.hypot(p[0] - o[0], p[1] - o[1]);
      };
      return curves.slice(count).map((c) => {
        const [s, e] = [xy(inputs, c.start), xy(inputs, c.end)];
        if (c.kind === 'arc') {
          const corner = curves.slice(0, count).find((o) => o.kind === 'arc' && o.center === c.center) as Json;
          return radius(c) - radius(corner);
        }
        const along = (side: Json) => {
          const [a, b] = [xy(inputs, side.start), xy(inputs, side.end)];
          const u = [b[0] - a[0], b[1] - a[1]];
          const l = Math.hypot(u[0] as number, u[1] as number);
          const d = (p: readonly number[]) =>
            Math.abs(((p[0] as number) - a[0]) * (u[1] as number) - ((p[1] as number) - a[1]) * (u[0] as number)) / l;
          return [d(s), d(e)];
        };
        const parallel = sides.map(along).filter(([p, q]) => Math.abs((p as number) - (q as number)) < 1e-6);
        return Math.min(...parallel.map(([p]) => p as number));
      });
    }

    for (const round of ['alternate', 'all'] as const)
      it(`keeps the distance of an offset of a hexagon with ${round === 'all' ? 'every corner' : 'every other corner'} filleted editable`, () => {
        const { t, count } = hexagon(round);
        t.session.setSettings({ offset: 1 });
        // Just outside the side from the first corner to the second.
        const inputs = use(t, 'offset', [[15.17, 8.76]], ok(t));
        expect(rowsOf(inputs, 'curves')).toHaveLength(2 * count);
        for (const d of distances(inputs, count)) expect(d).toBeCloseTo(1, 6);
        const dof = t.session.getState().dof;
        const label = t.session.labels().find((l) => l.text === '1 mm');
        const result = t.session.setDimension(label?.id as string, '2');
        expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
        for (const d of distances(t.inputs(), count)) expect(d).toBeCloseTo(2, 6);
        expect(t.session.getState().dof).toBe(dof);
      });
  });
});

describe('mirror', () => {
  it('copies the selection across a line, each point held symmetric', () => {
    const t = openTestSession(gcs);
    const l = line(t, [10, 10], [20, 25]);
    t.session.setTool('select');
    t.session.select([l.id as string]);
    t.session.setTool('mirror');
    t.session.select([l.id as string]);
    t.move(0, 15);
    t.click(0, 15);
    expect(t.session.getState().message).toBeNull();
    const inputs = t.inputs();
    const copy = rowsOf(inputs, 'curves')[1] as Json;
    expect(xy(inputs, copy.start)[0]).toBeCloseTo(-10, 9);
    expect(xy(inputs, copy.end)[1]).toBeCloseTo(25, 9);
    expect(kinds(inputs, 'constraints').filter((k) => k === 'symmetric')).toHaveLength(2);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('picks the curves by clicks with nothing selected, then the line after Enter', () => {
    const t = openTestSession(gcs);
    const a = line(t, [10, 10], [20, 25]);
    const b = line(t, [10, 30], [20, 40]);
    const axis = line(t, [0, 0], [0, 50]);
    t.session.setTool('mirror');
    expect(t.session.getState().mirror).toEqual({ armed: 'curves', curves: 0 });
    // Clicks add curves; a second click on one takes it back out.
    for (const p of [
      [15, 17.5],
      [15, 35],
      [0, 25],
      [0, 25],
    ] as [number, number][]) {
      t.move(...p);
      t.click(...p);
    }
    expect(t.session.getState().selection).toEqual([a.id, b.id]);
    expect(t.session.getState().mirror).toEqual({ armed: 'curves', curves: 2 });
    expect(rowsOf(t.inputs(), 'curves')).toHaveLength(3);
    t.key('Enter');
    expect(t.session.getState().mirror?.armed).toBe('line');
    t.move(0, 25);
    t.click(0, 25);
    expect(t.session.getState().message).toBeNull();
    const copies = rowsOf(t.inputs(), 'curves').slice(3);
    expect(copies).toHaveLength(2);
    expect(xy(t.inputs(), (copies[0] as Json).start)[0]).toBeCloseTo(-10, 9);
    expect(readsClean(t.editor)).toBe(true);
    // Ready for the next mirror; the axis line was never copied.
    expect(t.session.getState().mirror).toEqual({ armed: 'curves', curves: 0 });
    expect(rowsOf(t.inputs(), 'curves').filter((c) => c.id === axis.id)).toHaveLength(1);
  });

  it('takes a sketch axis clicked while picking curves as the line', () => {
    const t = openTestSession(gcs);
    const a = line(t, [10, 10], [20, 25]);
    t.session.setTool('mirror');
    t.move(15, 17.5);
    t.click(15, 17.5);
    expect(t.session.getState().selection).toEqual([a.id]);
    t.move(-70, 0);
    t.click(-70, 0);
    expect(t.session.getState().message).toBeNull();
    const copy = rowsOf(t.inputs(), 'curves')[1] as Json;
    expect(xy(t.inputs(), copy.start)[1]).toBeCloseTo(-10, 9);
  });

  it('keeps a mirrored ellipse the same shape as its original when that changes', () => {
    const t = openTestSession(gcs);
    const ellipse = (clicks: [number, number][]): Json => {
      t.session.setTool('ellipse');
      for (const c of clicks) {
        t.move(...c);
        t.click(...c);
      }
      return rowsOf(t.inputs(), 'curves').at(-1) as Json;
    };
    const source = ellipse([
      [20, 20],
      [30, 20],
      [20, 25],
    ]);
    const dof = t.session.getState().dof;
    t.session.setTool('mirror');
    t.session.select([source.id as string]);
    t.move(0, 40);
    t.click(0, 40);
    expect(t.session.getState().message).toBeNull();
    // The copy follows its original and takes none of its freedom.
    expect(t.session.getState().dof).toBe(dof);
    const copy = rowsOf(t.inputs(), 'curves').at(-1) as Json;
    expect(copy.id).not.toBe(source.id);
    // Equal to a fatter ellipse held where it is: the original's minor radius changes, and the copy's with it.
    const other = ellipse([
      [60, 60],
      [70, 60],
      [60, 68],
    ]);
    t.session.setTool('select');
    t.session.select([other.id as string]);
    expect(t.session.applyConstraint('fix').ok).toBe(true);
    t.session.select([source.id as string, other.id as string]);
    expect(t.session.applyConstraint('equal').ok).toBe(true);
    const curves = rowsOf(t.inputs(), 'curves');
    const minor = (id: unknown) => curves.find((c) => c.id === id)?.minorRadius as number;
    expect(Math.abs(minor(source.id) - 5)).toBeGreaterThan(0.5);
    expect(minor(copy.id)).toBeCloseTo(minor(source.id), 6);
    expect(readsClean(t.editor)).toBe(true);
  });

  describe('copies of fully constrained and dragged curves', () => {
    let made = 0;
    // Ids of their own, apart from the test document's and the editor's.
    const m = new RowMaker((kind) => {
      const bytes = new Uint8Array(16);
      bytes[0] = 0xdd;
      new DataView(bytes.buffer).setUint32(12, ++made);
      return `${kind}_${base32Encode(bytes)}`;
    });
    const origin = standardOperand('origin');
    const xAxis = standardOperand('x');
    const P = (row: Json) => pointOperand(row.id as string);
    const C = (row: Json) => curveOperand(row.id as string);
    const dim = (kind: string, fields: Json, mm: number) => m.dimension(kind, fields, m.value(`${mm} mm`), mm);

    /** A point held at the sketch origin, and construction circles about it held by radius dimensions. */
    function hub(rows: { points: Json[]; curves: Json[]; constraints: Json[] }, radii: number[]): Json[] {
      const o = m.point(0, 0);
      rows.points.push(o);
      for (const kind of ['horizontal', 'vertical'])
        rows.constraints.push(m.geometric(kind, { of: { points: { a: origin, b: P(o) } } }));
      return radii.map((r) => {
        const circle = m.circle(o.id as string, r, true);
        rows.curves.push(circle);
        rows.constraints.push(dim('radius', { curve: C(circle) }, r));
        return circle;
      });
    }

    /**
     * A gear tooth flank: an arc from a tip circle (r 45) to a root circle
     * (r 35), its centre on a circle of r 30 and 8 above the x axis, radius 25.
     */
    function flank() {
      const rows = { points: [] as Json[], curves: [] as Json[], constraints: [] as Json[] };
      const [root, tip, centres] = hub(rows, [35, 45, 30]) as [Json, Json, Json];
      const [c, s, e] = [m.point(28.9, 8), m.point(17.6, 30.3), m.point(30.7, 32.9)];
      const arc = m.arc(c.id as string, e.id as string, s.id as string);
      const height = dim('distanceY', { a: origin, b: P(c) }, 8);
      const radius = dim('radius', { curve: C(arc) }, 25);
      rows.points.push(c, s, e);
      rows.curves.push(arc);
      rows.constraints.push(
        m.geometric('pointOnCurve', { point: P(c), curve: C(centres) }),
        m.geometric('pointOnCurve', { point: P(e), curve: C(tip) }),
        m.geometric('pointOnCurve', { point: P(s), curve: C(root) }),
        height,
        radius,
      );
      return { rows, arc, root, height, radius };
    }

    /** A session holding `rows`, solved and fully constrained. */
    function open(rows: { points: Json[]; curves: Json[]; constraints: Json[] }): TestSession {
      const t = openTestSession(gcs);
      expect(t.session.insert({ label: 'Draw', add: rows }).ok).toBe(true);
      expect(t.session.getState().dof).toBe(0);
      return t;
    }

    /** Mirrors the curves across the sketch's x axis; returns the copies, in the order of the originals. */
    function mirrorAcrossX(t: TestSession, curves: string[]): Json[] {
      const before = rowsOf(t.inputs(), 'curves').length;
      t.session.setTool('mirror');
      t.session.select(curves);
      t.move(-70, 0);
      t.click(-70, 0);
      const message = t.session.getState().message;
      expect(message, message ?? '').toBeNull();
      const copies = rowsOf(t.inputs(), 'curves').slice(before);
      expect(copies).toHaveLength(curves.length);
      return copies;
    }

    /** Checks the copy is the original reflected in the x axis, an arc turned round. */
    function expectMirrored(t: TestSession, id: string, copy: Json) {
      const inputs = t.inputs();
      const curves = rowsOf(inputs, 'curves');
      const original = curves.find((c) => c.id === id) as Json;
      const now = curves.find((c) => c.id === copy.id) as Json;
      const pairs: [string, string][] =
        original.kind === 'arc'
          ? [
              ['center', 'center'],
              ['start', 'end'],
              ['end', 'start'],
            ]
          : original.kind === 'circle'
            ? [['center', 'center']]
            : [
                ['start', 'start'],
                ['end', 'end'],
              ];
      for (const [from, to] of pairs) {
        const [x, y] = xy(inputs, original[from]);
        const [u, v] = xy(inputs, now[to]);
        expect(u).toBeCloseTo(x, 7);
        expect(v).toBeCloseTo(-y, 7);
      }
      if (original.kind === 'circle') expect(now.radius as number).toBeCloseTo(original.radius as number, 7);
    }

    it('mirrors an arc, which stays fully constrained and follows its original', () => {
      const { rows, arc, height, radius } = flank();
      const t = open(rows);
      const [copy] = mirrorAcrossX(t, [arc.id as string]) as [Json];
      expect(copy.kind).toBe('arc');
      expectMirrored(t, arc.id as string, copy);
      expect(t.session.getState().dof).toBe(0);
      expect(readsClean(t.editor)).toBe(true);
      expect(t.session.setDimension(height.id as string, '11 mm').ok).toBe(true);
      expect(t.session.setDimension(radius.id as string, '22 mm').ok).toBe(true);
      expect(xy(t.inputs(), copy.center)[1]).toBeCloseTo(-11, 7);
      expectMirrored(t, arc.id as string, copy);
      expect(t.session.getState().dof).toBe(0);
    });

    it('mirrors a circle, which follows its original', () => {
      const rows = { points: [] as Json[], curves: [] as Json[], constraints: [] as Json[] };
      const c = m.point(20, 10);
      const circle = m.circle(c.id as string, 4);
      const height = dim('distanceY', { a: origin, b: P(c) }, 10);
      const radius = dim('radius', { curve: C(circle) }, 4);
      rows.points.push(c);
      rows.curves.push(circle);
      rows.constraints.push(dim('distanceX', { a: origin, b: P(c) }, 20), height, radius);
      const t = open(rows);
      const [copy] = mirrorAcrossX(t, [circle.id as string]) as [Json];
      expectMirrored(t, circle.id as string, copy);
      expect(t.session.getState().dof).toBe(0);
      expect(t.session.setDimension(height.id as string, '13 mm').ok).toBe(true);
      expect(t.session.setDimension(radius.id as string, '6 mm').ok).toBe(true);
      expectMirrored(t, circle.id as string, copy);
      expect(t.session.getState().dof).toBe(0);
    });

    it('mirrors an arc and a line that share an end, the line ending on the axis', () => {
      const { rows, arc, height, radius } = flank();
      // From the arc's end on the root circle straight down to the x axis.
      const s = rows.points.find((p) => p.id === arc.end) as Json;
      const foot = m.point(17.6, 0);
      const line = m.line(s.id as string, foot.id as string);
      rows.points.push(foot);
      rows.curves.push(line);
      rows.constraints.push(
        m.geometric('vertical', { of: C(line) }),
        m.geometric('pointOnCurve', { point: P(foot), curve: xAxis }),
      );
      const t = open(rows);
      const [arcCopy, lineCopy] = mirrorAcrossX(t, [arc.id as string, line.id as string]) as [Json, Json];
      // The copies meet where the originals do, and the line's foot is its own image.
      expect(lineCopy.start).toBe(arcCopy.start);
      expect(lineCopy.end).toBe(foot.id);
      expectMirrored(t, arc.id as string, arcCopy);
      expectMirrored(t, line.id as string, lineCopy);
      expect(t.session.getState().dof).toBe(0);
      expect(t.session.setDimension(height.id as string, '6 mm').ok).toBe(true);
      expect(t.session.setDimension(radius.id as string, '27 mm').ok).toBe(true);
      expectMirrored(t, arc.id as string, arcCopy);
      expectMirrored(t, line.id as string, lineCopy);
      expect(t.session.getState().dof).toBe(0);
      expect(readsClean(t.editor)).toBe(true);
    });

    it('mirrors an arc ending on the axis, and a half circle on it', () => {
      const rows = { points: [] as Json[], curves: [] as Json[], constraints: [] as Json[] };
      const [ring] = hub(rows, [20]) as [Json];
      // An arc from the x axis up round to a point on the ring, centre (30, 5), radius 12.
      const [c, s, e] = [m.point(30, 5), m.point(30 + Math.sqrt(119), 0), m.point(18, 5)];
      const arc = m.arc(c.id as string, s.id as string, e.id as string);
      const radius = dim('radius', { curve: C(arc) }, 12);
      rows.points.push(c, s, e);
      rows.curves.push(arc);
      rows.constraints.push(
        dim('distanceX', { a: origin, b: P(c) }, 30),
        dim('distanceY', { a: origin, b: P(c) }, 5),
        radius,
        m.geometric('pointOnCurve', { point: P(s), curve: xAxis }),
        m.geometric('pointOnCurve', { point: P(e), curve: C(ring) }),
      );
      // A half circle above the axis, its centre and ends on it.
      const [hc, hs, he] = [m.point(-30, 0), m.point(-25, 0), m.point(-35, 0)];
      const half = m.arc(hc.id as string, hs.id as string, he.id as string);
      rows.points.push(hc, hs, he);
      rows.curves.push(half);
      rows.constraints.push(
        dim('distanceX', { a: P(hc), b: origin }, 30),
        dim('radius', { curve: C(half) }, 5),
        ...[hc, hs, he].map((p) => m.geometric('pointOnCurve', { point: P(p), curve: xAxis })),
      );
      const t = open(rows);
      const [arcCopy, halfCopy] = mirrorAcrossX(t, [arc.id as string, half.id as string]) as [Json, Json];
      expect(arcCopy.end).toBe(s.id);
      expect([halfCopy.center, halfCopy.start, halfCopy.end]).toEqual([hc.id, he.id, hs.id]);
      expectMirrored(t, arc.id as string, arcCopy);
      expectMirrored(t, half.id as string, halfCopy);
      expect(t.session.getState().dof).toBe(0);
      expect(t.session.setDimension(radius.id as string, '14 mm').ok).toBe(true);
      expectMirrored(t, arc.id as string, arcCopy);
      expect(t.session.getState().dof).toBe(0);
    });

    it('moves a mirrored arc with its original when that is dragged', () => {
      const t = openTestSession(gcs);
      t.session.setTool('arc');
      t.click(30, 10);
      t.click(10, 10);
      t.click(20, 20);
      const arc = rowsOf(t.inputs(), 'curves').at(-1) as Json;
      const dof = t.session.getState().dof;
      const [copy] = mirrorAcrossX(t, [arc.id as string]) as [Json];
      expect(t.session.getState().dof).toBe(dof);
      t.session.setTool('select');
      t.down(30, 10);
      t.move(31, 12);
      t.up(32, 14);
      expect(xy(t.inputs(), arc.start)).not.toEqual([30, 10]);
      expectMirrored(t, arc.id as string, copy);
      expect(readsClean(t.editor)).toBe(true);
    });
  });
});
