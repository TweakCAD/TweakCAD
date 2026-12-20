/**
 * Modelled threads on the real kernel: a tapped hole and a threaded shaft
 * over the M3 to M12 sizes, each compared with the volume its ISO 68-1 groove
 * must remove and each cut checked on the material it changed, partial
 * threads, threads that stop inside the material, what the faces are called,
 * and what pauses.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel, type ShapeHandle } from 'occt-wasm';
import {
  makeSet,
  readDocument,
  resolve,
  writeRecord,
  type EntityRecord,
  type NamedEntity,
  type Vec3,
} from '@tweakcad/format';
import { grooveOf, grooveVolume, type ThreadSpec } from './builders/thread';
import { DocBuilder } from './docBuilder';
import { evaluateDocument, type Evaluation } from './evaluate';
import { ISO_METRIC, threadSize } from './threadTable';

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

/** A cut of a thread's groove, measured on the material between the body and the result. */
interface GrooveCut {
  /** What went from the body. */
  gone: number;
  /** The part of the groove inside the body. */
  inside: number;
  /** What the result has that the body had not. */
  came: number;
}

/** Each cut of a thread's groove the kernel makes while `run` runs. */
function grooveCuts(run: () => void): GrooveCut[] {
  const grooves = new Set<ShapeHandle>();
  const cuts: GrooveCut[] = [];
  const { threadGroove, cutWithHistory } = k;
  k.threadGroove = (...args) => {
    const groove = threadGroove.apply(k, args);
    grooves.add(groove);
    return groove;
  };
  k.cutWithHistory = (body, tool, ...rest) => {
    const made = cutWithHistory.call(k, body, tool, ...rest);
    if (grooves.has(tool)) {
      const pieces = [k.intersect(body, tool), k.cut(body, made.result), k.cut(made.result, body)];
      const [inside, gone, came] = pieces.map((h) => k.getVolume(h)) as [number, number, number];
      for (const h of pieces) k.release(h);
      cuts.push({ gone, inside, came });
    }
    return made;
  };
  try {
    run();
  } finally {
    k.threadGroove = threadGroove;
    k.cutWithHistory = cutWithHistory;
  }
  return cuts;
}

/** Every cut took the part of its groove inside the body, and nothing else went or came. */
function expectCutExactly(cuts: readonly GrooveCut[], count: number): void {
  expect(cuts).toHaveLength(count);
  for (const { gone, inside, came } of cuts) {
    expect(inside).toBeGreaterThan(0);
    expect(gone / inside).toBeCloseTo(1, 7);
    expect(came / inside).toBeCloseTo(0, 7);
  }
}

const stateOf = (ev: Evaluation, d: DocBuilder) => ev.parts.get(d.partId)!.state;
const all = (ev: Evaluation, d: DocBuilder) => [...stateOf(ev, d).entities.values()];
const facesOf = (ev: Evaluation, d: DocBuilder) => all(ev, d).filter((e) => e.kind === 'face');
const bodiesOf = (ev: Evaluation, d: DocBuilder) => all(ev, d).filter((e) => e.kind === 'body');
const volume = (ev: Evaluation, d: DocBuilder) =>
  bodiesOf(ev, d).reduce((sum, e) => sum + (ev.adapter.measures(e.key).volume as number), 0);
const pick = (ev: Evaluation, d: DocBuilder, e: NamedEntity) => writeRecord(e, stateOf(ev, d), ev.adapter);
const ref = (record: EntityRecord): Json => ({ entity: record });

function adopt(d: DocBuilder, ev: Evaluation): void {
  for (const name of Object.values(ev.names.toJson())) d.names.intern(name);
}

const spec = (d: DocBuilder, designation: string, cls: string) => ({
  standard: d.val(`"${ISO_METRIC}"`),
  designation: d.val(`"${designation}"`),
  class: d.val(`"${cls}"`),
  modelled: d.val('true'),
});

/** What a thread of the size removes along `length` from a cylinder of `radius`. */
function removes(designation: string, internal: boolean, radius: number, length: number, clearance = 0): number {
  const threadSpec: ThreadSpec = {
    standard: ISO_METRIC,
    class: internal ? '6H' : '6g',
    internal,
    size: threadSize(ISO_METRIC, designation),
    modelled: true,
    clearance,
  };
  return grooveVolume(grooveOf(threadSpec, radius, length));
}

/** A plate on the XY plane, `depth` thick, from 0,0 to 60,40. */
function plate(d: DocBuilder, depth: number): void {
  const s = d.sketch('xy', (x) => x.rect(0, 0, 60, 40));
  d.extrude({ sketch: s.feature, profiles: [s.region([1, 1])], sides: [{ distance: `${depth} mm` }] });
}

function hole(
  d: DocBuilder,
  plateDepth: number,
  thread: Json,
  o: { depth?: string; at?: [number, number][] } = {},
): string {
  return d.feature('core.hole', {
    placement: {
      frame: {
        attach: {
          support: [{ standard: { name: 'xy' } }],
          mode: d.val('"plane"'),
          offset: d.val(`placement(vector(0 mm, 0 mm, ${plateDepth} mm), rotate(vector(0, 0, 1), 0 deg))`),
          flip: d.val('false'),
        },
      },
    },
    positions: (o.at ?? [[20, 20]]).map(([x, y]) => ({
      id: d.id('hp'),
      at: { at: { v: d.val(`vector(${x} mm, ${y} mm, 0 mm)`) } },
    })),
    kind: d.val('"simple"'),
    diameter: d.val('6 mm'),
    depth: o.depth ? { distance: { d: d.val(o.depth) } } : { throughAll: {} },
    tip: { flat: {} },
    thread: { thread },
  });
}

/** A round shaft of `radius`, `length` long, up from the XY plane. */
function shaft(d: DocBuilder, radius: number, length: number): void {
  const s = d.sketch('xy', (x) => x.circle(0, 0, radius));
  d.extrude({ sketch: s.feature, profiles: [s.region([0, 0])], sides: [{ distance: `${length} mm` }] });
}

const cylinderFace = (ev: Evaluation, d: DocBuilder) => {
  const face = facesOf(ev, d).find((f) => ev.adapter.measures(f.key).surface === 'cylinder');
  if (!face) throw new Error('no cylinder');
  return face;
};

/** A shaft with its face threaded from the document before it. */
function threadedShaft(
  make: (d: DocBuilder) => void,
  thread: (d: DocBuilder, face: Json, ev: Evaluation) => void,
): { d: DocBuilder; ev: Evaluation } {
  const first = new DocBuilder();
  make(first);
  const base = build(first);
  const d = new DocBuilder();
  make(d);
  adopt(d, base);
  thread(d, ref(pick(base, first, cylinderFace(base, first))), base);
  return { d, ev: evaluate(d) };
}

/** Size, tap drill, and lengths a swept groove failed at: a hole's, then a shaft's. */
const SIZES: [string, number, number, number][] = [
  ['M3', 2.5, 12, 10],
  ['M4', 3.3, 8, 12],
  ['M5', 4.2, 10, 6],
  ['M6', 5, 20, 10],
  ['M8', 6.8, 8, 12],
  ['M10', 8.5, 16, 16],
  ['M12', 10.2, 6, 10],
  ['M8x1', 7, 8, 12],
  ['M10x1.25', 8.8, 10, 10],
  ['M12x1.5', 10.5, 6, 10],
];

describe('a modelled tapped hole', () => {
  for (const [designation, tap, length] of SIZES) {
    it(`${designation}, ${length} mm through a plate`, { timeout: 60_000 }, () => {
      const d = new DocBuilder();
      plate(d, length);
      hole(d, length, spec(d, designation, '6H'));
      let ev!: Evaluation;
      expectCutExactly(
        grooveCuts(() => (ev = build(d))),
        1,
      );
      const drilled = 60 * 40 * length - Math.PI * (tap / 2) ** 2 * length;
      expect(volume(ev, d) / (drilled - removes(designation, true, tap / 2, length))).toBeCloseTo(1, 7);
      expect(bodiesOf(ev, d)).toHaveLength(1);
      expect(ev.parts.get(d.partId)!.threads.size).toBe(0);
    });
  }

  it('stops at the end of a blind bore', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 20);
    hole(d, 20, spec(d, 'M6', '6H'), { depth: '12 mm' });
    const ev = build(d);
    const drilled = 60 * 40 * 20 - Math.PI * 2.5 ** 2 * 12;
    expect(volume(ev, d) / (drilled - removes('M6', true, 2.5, 12))).toBeCloseTo(1, 7);
  });

  it('threads every position, and a pick on any face finds that face', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 8);
    hole(d, 8, spec(d, 'M5', '6H'), {
      at: [
        [15, 20],
        [30, 20],
        [45, 20],
      ],
    });
    const ev = build(d);
    const drilled = 60 * 40 * 8 - 3 * Math.PI * 2.1 ** 2 * 8;
    expect(volume(ev, d) / (drilled - 3 * removes('M5', true, 2.1, 8))).toBeCloseTo(1, 7);
    for (const face of facesOf(ev, d)) {
      const found = resolve(pick(ev, d, face), stateOf(ev, d), ev.adapter) as {
        outcome: string;
        entities: readonly NamedEntity[];
      };
      expect(found.outcome).toBe('same');
      expect(found.entities.map((e) => e.key)).toEqual([face.key]);
    }
  });

  it('measures no body along a row of tapped holes', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 8);
    hole(d, 8, spec(d, 'M5', '6H'), { at: [[15, 20]] });
    hole(d, 8, spec(d, 'M6', '6H'), { at: [[30, 20]] });
    hole(d, 8, spec(d, 'M4', '6H'), { at: [[45, 20]] });
    const measured = new Map<number, number>();
    const getVolume = k.getVolume.bind(k);
    k.getVolume = (shape) => {
      measured.set(shape, (measured.get(shape) ?? 0) + 1);
      return getVolume(shape);
    };
    try {
      build(d);
    } finally {
      k.getVolume = getVolume;
    }
    // Each drill tells from its history that it took some of the body away.
    expect(measured.size).toBe(0);
  });

  it('taps each body a through hole cuts along its own stretch of the bore', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 8);
    // A second plate, 8 thick, 4 above the first.
    const upper = d.sketch('xy', (x) => x.rect(0, 0, 60, 40), 12);
    d.extrude({ sketch: upper.feature, profiles: [upper.region([1, 1])], sides: [{ distance: '8 mm' }] });
    hole(d, 20, spec(d, 'M6', '6H'));
    const ev = build(d);
    const tapped = 60 * 40 * 8 - Math.PI * 2.5 ** 2 * 8 - removes('M6', true, 2.5, 8);
    const plates = bodiesOf(ev, d);
    expect(plates).toHaveLength(2);
    for (const p of plates) expect((ev.adapter.measures(p.key).volume as number) / tapped).toBeCloseTo(1, 7);
  });

  it('takes what is left of the groove where a bore breaks out of the body', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 8);
    hole(d, 8, spec(d, 'M6', '6H'), { at: [[1, 20]] });
    const ev = build(d);
    expect(bodiesOf(ev, d)).toHaveLength(1);
    const drilled = 60 * 40 * 8 - Math.PI * 2.5 ** 2 * 8;
    expect(volume(ev, d)).toBeGreaterThan(drilled);
    expect(volume(ev, d)).toBeLessThan(60 * 40 * 8);
  });

  it('pauses when it is copied, as a copy would have no thread', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 8);
    const h = hole(d, 8, spec(d, 'M6', '6H'));
    d.feature('core.pattern', {
      of: { features: makeSet([{ object: { feature: { id: h } } }]) },
      layout: {
        linear: {
          directions: [
            {
              direction: { axis: { axis: d.val('"x"'), reversed: d.val('false') } },
              count: d.val('2'),
              spacing: { equal: { s: d.val('20 mm') } },
            },
          ],
        },
      },
      skip: makeSet([]),
      vary: [],
      operation: { op: d.val('"new"'), targets: { all: {} }, keepTools: d.val('false') },
    });
    expect(evaluate(d).pauses).not.toEqual([]);
  });
});

describe('a modelled thread on a shaft', () => {
  for (const [designation, , , length] of SIZES) {
    const radius = threadSize(ISO_METRIC, designation).major / 2;
    it(`${designation}, ${length} mm`, { timeout: 60_000 }, () => {
      let made!: { d: DocBuilder; ev: Evaluation };
      const cuts = grooveCuts(
        () =>
          (made = threadedShaft(
            (x) => shaft(x, radius, length),
            (x, face) =>
              void x.feature('core.thread', {
                faces: makeSet([face]),
                ...spec(x, designation, '6g'),
                length: { full: {} },
              }),
          )),
      );
      const { d, ev } = made;
      expect(ev.pauses).toEqual([]);
      expectCutExactly(cuts, 1);
      expect(
        volume(ev, d) / (Math.PI * radius ** 2 * length - removes(designation, false, radius, length)),
      ).toBeCloseTo(1, 7);
      expect(ev.parts.get(d.partId)!.threads.size).toBe(0);
    });
  }

  it('runs a length from one end, and stops inside the material', { timeout: 60_000 }, () => {
    const { d, ev } = threadedShaft(
      (x) => shaft(x, 3, 20),
      (x, face, base) => {
        const end = [...stateOf(base, x).entities.values()].find((e) => {
          const m = base.adapter.measures(e.key);
          return e.kind === 'edge' && m.curve === 'circle' && Math.abs((m.center as Vec3)[2] - 20) < 1e-9;
        });
        const from = ref(writeRecord(end as NamedEntity, stateOf(base, x), base.adapter));
        x.feature('core.thread', {
          faces: makeSet([face]),
          ...spec(x, 'M6', '6g'),
          length: { distance: { d: x.val('8 mm'), from } },
        });
      },
    );
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, d) / (Math.PI * 9 * 20 - removes('M6', false, 3, 8))).toBeCloseTo(1, 7);
  });

  it('takes the part of the groove a thinner shaft reaches', { timeout: 60_000 }, () => {
    const { d, ev } = threadedShaft(
      (x) => shaft(x, 2.9, 10),
      (x, face) =>
        void x.feature('core.thread', { faces: makeSet([face]), ...spec(x, 'M6', '6g'), length: { full: {} } }),
    );
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, d) / (Math.PI * 2.9 ** 2 * 10 - removes('M6', false, 2.9, 10))).toBeCloseTo(1, 7);
  });

  it('keeps a pick on its root through a change of length', { timeout: 60_000 }, () => {
    const make = (length: number) =>
      threadedShaft(
        (x) => shaft(x, 3, length),
        (x, face) =>
          void x.feature('core.thread', { faces: makeSet([face]), ...spec(x, 'M6', '6g'), length: { full: {} } }),
      );
    const a = make(10);
    expect(a.ev.pauses).toEqual([]);
    const root = facesOf(a.ev, a.d).find((f) => {
      if (a.ev.adapter.measures(f.key).surface !== 'cylinder') return false;
      const { surface } = a.ev.adapter.faceGeometry(f.key);
      return surface.kind === 'cylinder' && (surface.radii[0] as number) < 2.6;
    }) as NamedEntity;
    expect(root).toBeDefined();
    const record = pick(a.ev, a.d, root);
    const b = make(11);
    expect(b.ev.pauses).toEqual([]);
    expect(resolve(record, stateOf(b.ev, b.d), b.ev.adapter).outcome).not.toBe('gone');
  });
});

describe('the groove', () => {
  const threadSpec = (internal: boolean, clearance = 0): ThreadSpec => ({
    standard: ISO_METRIC,
    class: internal ? '6H' : '6g',
    internal,
    size: threadSize(ISO_METRIC, 'M6'),
    modelled: true,
    clearance,
  });

  it('is the ISO 68-1 profile at the basic diameters', () => {
    const H = (Math.sqrt(3) / 2) * 1;
    const minor = 3 - (5 * H) / 8;
    expect(grooveOf(threadSpec(true), minor, 10)).toMatchObject({
      rootRadius: 3,
      rootHalfWidth: 1 / 16,
      coverHalfWidth: expect.closeTo(3 / 8, 9),
    });
    expect(grooveOf(threadSpec(false), 3, 10)).toMatchObject({
      rootRadius: expect.closeTo(minor, 9),
      rootHalfWidth: 1 / 8,
      coverHalfWidth: expect.closeTo(7 / 16, 9),
    });
  });

  it('has nothing to cut where the cylinder is past the thread', () => {
    expect(() => grooveOf(threadSpec(true), 3, 10)).toThrow(/no groove/);
    expect(() => grooveOf(threadSpec(false), 2.4, 10)).toThrow(/no groove/);
  });

  it('moves by half the clearance, towards the axis on a shaft and away in a bore', () => {
    const H = (Math.sqrt(3) / 2) * 1;
    const minor = 3 - (5 * H) / 8;
    expect(grooveOf(threadSpec(true, 0.4), minor + 0.2, 10)).toMatchObject({
      rootRadius: 3.2,
      rootHalfWidth: 1 / 16,
      coverHalfWidth: expect.closeTo(3 / 8, 9),
    });
    expect(grooveOf(threadSpec(false, 0.4), 2.8, 10)).toMatchObject({
      rootRadius: expect.closeTo(minor - 0.2, 9),
      rootHalfWidth: 1 / 8,
      coverHalfWidth: expect.closeTo(7 / 16, 9),
    });
  });
});

describe('a modelled thread with a clearance', () => {
  const withClearance = (x: DocBuilder, designation: string, cls: string, clearance: string) => ({
    ...spec(x, designation, cls),
    clearance: x.val(clearance),
  });

  it('is smaller across on a shaft whose diameter is its crest', { timeout: 60_000 }, () => {
    const { d, ev } = threadedShaft(
      (x) => shaft(x, 3.8, 6),
      (x, face) =>
        void x.feature('core.thread', {
          faces: makeSet([face]),
          ...withClearance(x, 'M8', '6g', '0.4 mm'),
          length: { full: {} },
        }),
    );
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, d) / (Math.PI * 3.8 ** 2 * 6 - removes('M8', false, 3.8, 6, 0.4))).toBeCloseTo(1, 7);
  });

  it('turns a shaft thicker than its crest down to it, and names the crest', { timeout: 60_000 }, () => {
    const { d, ev } = threadedShaft(
      (x) => shaft(x, 4, 6),
      (x, face) =>
        void x.feature('core.thread', {
          faces: makeSet([face]),
          ...withClearance(x, 'M8', '6g', '0.4 mm'),
          length: { full: {} },
        }),
    );
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, d) / (Math.PI * 3.8 ** 2 * 6 - removes('M8', false, 3.8, 6, 0.4))).toBeCloseTo(1, 7);
    const roles = facesOf(ev, d).map((f) => (ev.names.get(f.ladder[f.ladder.length - 1] as string) as Json).role);
    expect(roles).toContain('crest');
  });

  it('turns a bore narrower than its crest out to it', { timeout: 60_000 }, () => {
    const plain = (x: DocBuilder) => {
      plate(x, 8);
      x.feature('core.hole', {
        placement: {
          frame: {
            attach: {
              support: [{ standard: { name: 'xy' } }],
              mode: x.val('"plane"'),
              offset: x.val('placement(vector(0 mm, 0 mm, 8 mm), rotate(vector(0, 0, 1), 0 deg))'),
              flip: x.val('false'),
            },
          },
        },
        positions: [{ id: x.id('hp'), at: { at: { v: x.val('vector(20 mm, 20 mm, 0 mm)') } } }],
        kind: x.val('"simple"'),
        diameter: x.val('6.7 mm'),
        depth: { throughAll: {} },
        tip: { flat: {} },
        thread: { none: {} },
      });
    };
    const { d, ev } = threadedShaft(plain, (x, face) => {
      x.feature('core.thread', {
        faces: makeSet([face]),
        ...withClearance(x, 'M8', '6H', '0.4 mm'),
        length: { full: {} },
      });
    });
    expect(ev.pauses).toEqual([]);
    const crest = (8 - (5 * Math.sqrt(3) * 1.25) / 8 + 0.4) / 2;
    const widened = 60 * 40 * 8 - Math.PI * crest ** 2 * 8;
    expect(volume(ev, d) / (widened - removes('M8', true, crest, 8, 0.4))).toBeCloseTo(1, 7);
  });

  it('pauses on a shaft thicker than the size', { timeout: 60_000 }, () => {
    const { ev } = threadedShaft(
      (x) => shaft(x, 4.1, 6),
      (x, face) =>
        void x.feature('core.thread', {
          faces: makeSet([face]),
          ...withClearance(x, 'M8', '6g', '0.4 mm'),
          length: { full: {} },
        }),
    );
    expect(ev.pauses.map((p) => p.message)).toEqual([
      expect.stringMatching(/M8 thread fits a face of diameter 6\.\d+ to 8 mm, not 8\.2 mm/),
    ]);
  });

  it('drills a tapped hole bigger by its clearance, and the thread with it', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 8);
    hole(d, 8, withClearance(d, 'M8', '6H', '0.4 mm'));
    const ev = build(d);
    const drilled = 60 * 40 * 8 - Math.PI * 3.6 ** 2 * 8;
    expect(volume(ev, d) / (drilled - removes('M8', true, 3.6, 8, 0.4))).toBeCloseTo(1, 7);
  });

  it('records the diameters it is made at on a cosmetic thread', { timeout: 60_000 }, () => {
    const { d, ev } = threadedShaft(
      (x) => shaft(x, 3.8, 6),
      (x, face) =>
        void x.feature('core.thread', {
          faces: makeSet([face]),
          ...withClearance(x, 'M8', '6g', '0.4 mm'),
          modelled: x.val('false'),
          length: { full: {} },
        }),
    );
    expect(ev.pauses).toEqual([]);
    const [thread] = [...ev.parts.get(d.partId)!.threads.values()].flat();
    expect(thread).toMatchObject({ designation: 'M8', major: expect.closeTo(7.6, 9) });
  });
});

describe('a left-handed modelled thread', () => {
  const make = (hand: string | null, length = 10) =>
    threadedShaft(
      (x) => shaft(x, 3, length),
      (x, face) =>
        void x.feature('core.thread', {
          faces: makeSet([face]),
          ...spec(x, 'M6', '6g'),
          ...(hand ? { hand: x.val(`"${hand}"`) } : {}),
          length: { full: {} },
        }),
    );
  const body = (ev: Evaluation, d: DocBuilder) => {
    const handle = ev.parts.get(d.partId)!.shapes.values().next().value;
    if (handle === undefined) throw new Error('no body');
    return handle;
  };
  /** Whether the body holds material at `p`: what is left of a 0.05 mm cube there. */
  const holds = (ev: Evaluation, d: DocBuilder, p: Vec3) => {
    const box = k.makeBox(0.05, 0.05, 0.05);
    const cube = k.translate(box, p[0] - 0.025, p[1] - 0.025, p[2] - 0.025);
    return k.getVolume(k.intersect(body(ev, d), cube)) > 1e-6;
  };

  it('removes the same groove, turning the other way round the axis', { timeout: 60_000 }, () => {
    const right = make(null);
    const left = make('left');
    const explicit = make('right');
    for (const t of [right, left, explicit]) expect(t.ev.pauses).toEqual([]);
    const removed = Math.PI * 9 * 10 - removes('M6', false, 3, 10);
    expect(volume(left.ev, left.d) / removed).toBeCloseTo(1, 7);
    expect(volume(explicit.ev, explicit.d)).toBeCloseTo(volume(right.ev, right.d), 9);
    // The left-handed shaft is the right-handed one reflected in the plane through the axis and x: material at (0, y, z) in one is material at (0, -y, z) in the other.
    const r = 2.6;
    const heights = Array.from({ length: 8 }, (_, i) => 3 + i / 8);
    const at = (t: { ev: Evaluation; d: DocBuilder }, y: number) => heights.map((z) => holds(t.ev, t.d, [0, y, z]));
    expect(at(left, r)).toEqual(at(right, -r));
    expect(at(left, -r)).toEqual(at(right, r));
    expect(at(left, r)).not.toEqual(at(right, r));
    expect(at(right, r)).toContain(true);
    expect(at(right, r)).toContain(false);
  });

  it(
    'names its groove faces as a right-handed one does, and a pick on its root survives a change of length',
    { timeout: 60_000 },
    () => {
      const roles = (t: { ev: Evaluation; d: DocBuilder }) =>
        facesOf(t.ev, t.d)
          .map(
            (f) =>
              (t.ev.names.get(f.ladder[f.ladder.length - 1] as string) ?? {}) as { role?: string; src?: unknown[] },
          )
          // The documents differ by the hand's value, so their ids differ.
          .map((n) => `${n.role}:${JSON.stringify(n.src)}`.replace(/(feat|crv|reg)_[a-z0-9]+/g, '$1'))
          .sort();
      const a = make('left');
      expect(roles(a)).toEqual(roles(make(null)));
      const root = facesOf(a.ev, a.d).find((f) => {
        if (a.ev.adapter.measures(f.key).surface !== 'cylinder') return false;
        const { surface } = a.ev.adapter.faceGeometry(f.key);
        return surface.kind === 'cylinder' && (surface.radii[0] as number) < 2.6;
      }) as NamedEntity;
      const record = pick(a.ev, a.d, root);
      const b = make('left', 11);
      expect(b.ev.pauses).toEqual([]);
      expect(resolve(record, stateOf(b.ev, b.d), b.ev.adapter).outcome).not.toBe('gone');
    },
  );

  it('taps a hole left-handed', { timeout: 60_000 }, () => {
    const d = new DocBuilder();
    plate(d, 8);
    hole(d, 8, { ...spec(d, 'M6', '6H'), hand: d.val('"left"') });
    const ev = build(d);
    const drilled = 60 * 40 * 8 - Math.PI * 2.5 ** 2 * 8;
    expect(volume(ev, d) / (drilled - removes('M6', true, 2.5, 8))).toBeCloseTo(1, 7);
  });
});

describe('a tapped hole beside a threaded shaft', () => {
  it(
    'leaves the shaft under the names it had: the pieces the thread divides its chamfer edge into stay apart',
    { timeout: 60_000 },
    () => {
      /** The names of the faces and edges of the shaft, the body round the axis. */
      const shaftNames = (ev: Evaluation, d: DocBuilder) => {
        const part = ev.parts.get(d.partId)!;
        const [shape] = [...part.shapes].find(([, h]) => k.getBoundingBox(h).xmax < 10) ?? [];
        return all(ev, d)
          .filter((e) => e.body === shape && (e.kind === 'face' || e.kind === 'edge'))
          .map((e) => JSON.stringify([e.kind, e.ladder, e.branch]))
          .sort();
      };
      const threaded = (tapped: boolean) =>
        threadedShaft(
          (x) => shaft(x, 4, 30),
          (x, face, base) => {
            const end = [...stateOf(base, x).entities.values()].find((e) => {
              const m = base.adapter.measures(e.key);
              return e.kind === 'edge' && m.curve === 'circle' && Math.abs((m.center as Vec3)[2] - 30) < 1e-9;
            });
            const edge = ref(writeRecord(end as NamedEntity, stateOf(base, x), base.adapter));
            x.feature('core.chamfer', {
              sets: [{ size: { distance: { d: x.val('1 mm') } }, targets: makeSet([edge]) }],
            });
            x.feature('core.thread', { faces: makeSet([face]), ...spec(x, 'M8', '6g'), length: { full: {} } });
            const s = x.sketch('xy', (y) => y.rect(30, -15, 30, 30));
            x.extrude({ sketch: s.feature, profiles: [s.region([31, -14])], sides: [{ distance: '15 mm' }] });
            if (tapped) hole(x, 15, spec(x, 'M8', '6H'), { at: [[45, 0]], depth: '10 mm' });
          },
        );
      const plain = threaded(false);
      const tapped = threaded(true);
      expect(tapped.ev.pauses).toEqual([]);
      const before = shaftNames(plain.ev, plain.d);
      expect(before.some((n) => n.includes('"split"'))).toBe(true);
      expect(shaftNames(tapped.ev, tapped.d)).toEqual(before);
    },
  );
});
