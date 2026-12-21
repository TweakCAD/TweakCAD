/**
 * `core.derive` on the real kernel (11.1): bodies brought from another part,
 * an assembly or a library component, with insertion overrides, named as
 * the source with the derive step, so picks survive edits to the source.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BooleanOp, OcctKernel, type ShapeHandle } from 'occt-wasm';
import {
  indexItem,
  makeSet,
  readDocument,
  resolve,
  writeRecord,
  type EntityRecord,
  type NamedEntity,
  type NamedState,
} from '@tweakcad/format';
import { Docs } from './assemblyDocs';
import { evaluateDocument, type Evaluation } from './evaluate';
import type { Json, V3 } from './context';
import { instanceStep } from './variants';
import type { DocBuilder } from './docBuilder';
import { imported } from './primitivesDocs';

let k: OcctKernel;
const builds: Evaluation[] = [];

beforeAll(async () => {
  k = await OcctKernel.init();
});
afterAll(() => {
  for (const b of builds) b.adapter.dispose();
  k.releaseAll();
});

function evaluate(doc: Json): Evaluation {
  const read = readDocument(doc);
  expect(read.diagnostics.filter((d) => d.severity !== 'ignore')).toEqual([]);
  const ev = evaluateDocument(doc, k);
  builds.push(ev);
  return ev;
}

const close = (a: readonly number[], b: readonly number[], tol = 1e-6) =>
  a.every((v, i) => Math.abs(v - (b[i] as number)) <= tol);

function one(ev: Evaluation, state: NamedState, ref: Json): NamedEntity {
  const found = resolve(ref.entity as EntityRecord, state, ev.adapter);
  if (found.outcome !== 'same' || found.entities.length !== 1)
    throw new Error(`expected one entity, got ${found.outcome}`);
  return found.entities[0] as NamedEntity;
}

const measured = (ev: Evaluation, e: NamedEntity) =>
  ev.adapter.measures(e.key) as unknown as { normal: V3; centroid: V3; volume: number };

/** A source part of a box `width` wide, and an earlier box when `extra`; a host deriving it 20 mm up. */
function hosted(o: { width?: number; extra?: boolean; override?: string } = {}) {
  const d = new Docs();
  const source = d.part('Source');
  const width = source.parameter('width', `${o.width ?? 10} mm`);
  // The extra box sits away from the main one: an edit before it in the timeline.
  const extra = d.feature('core.primitive', {
    shape: { box: { width: d.val('4 mm'), depth: d.val('4 mm'), height: d.val('4 mm') } },
    frame: d.fixedFrame([40, 0, 0]),
    operation: { op: d.val('"new"'), targets: { all: {} }, keepTools: d.flag(false) },
  });
  if (o.extra) source.add(extra);
  const box = source.box(width, '10 mm', '10 mm');
  const host = d.part('Host');
  const own = host.box('6 mm', '6 mm', '6 mm', [0, 30, 0]);
  const derive = host.derive(
    { part: { id: source.id } },
    { at: [0, 0, 20], ...(o.override ? { overrides: [d.override(width, o.override)] } : {}) },
  );
  return { d, source, host, box, own, derive, doc: d.document({ part: { id: host.id } }) };
}

describe('core.derive', () => {
  it('brings the source bodies into the host, named with the derive step', () => {
    const t = hosted();
    const ev = evaluate(t.doc);
    expect(ev.pauses).toEqual([]);
    const host = ev.parts.get(t.host.id);
    expect(host?.state.bodies.size).toBe(2);
    const step = { op: { id: t.derive }, key: { derive: {} } };
    const top = measured(ev, one(ev, host?.state as NamedState, t.d.ref('face', t.box, '+z', [step])));
    expect(close(top.centroid, [0, 0, 25])).toBe(true);
    const body = one(ev, host?.state as NamedState, t.d.ref('body', t.box, 'body', [step], [indexItem(0) as Json]));
    expect(measured(ev, body).volume).toBeCloseTo(1000, 6);
  });

  it('keeps a pick on a derived face through an edit to the source part', () => {
    const before = hosted();
    const ev = evaluate(before.doc);
    const state = ev.parts.get(before.host.id)?.state as NamedState;
    const step = { op: { id: before.derive }, key: { derive: {} } };
    const record = writeRecord(one(ev, state, before.d.ref('face', before.box, '+x', [step])), state, ev.adapter);
    for (const edit of [{ width: 16 }, { extra: true }, { width: 4, extra: true }]) {
      const after = hosted(edit);
      const ev2 = evaluate(after.doc);
      const found = resolve(record, ev2.parts.get(after.host.id)?.state as NamedState, ev2.adapter);
      expect(found.outcome).toBe('same');
      const face = measured(ev2, (found as { entities: NamedEntity[] }).entities[0] as NamedEntity);
      expect(close(face.normal, [1, 0, 0])).toBe(true);
      expect(close(face.centroid, [(edit.width ?? 10) / 2, 0, 20])).toBe(true);
    }
  });

  it('builds the source as a variant with the derive overrides', () => {
    const t = hosted({ override: '30 mm' });
    const ev = evaluate(t.doc);
    expect(ev.pauses).toEqual([]);
    const step = { op: { id: t.derive }, key: { derive: {} } };
    const body = one(
      ev,
      ev.parts.get(t.host.id)?.state as NamedState,
      t.d.ref('body', t.box, 'body', [step], [indexItem(0) as Json]),
    );
    expect(measured(ev, body).volume).toBeCloseTo(3000, 6);
    // The source part as written is untouched.
    const own = one(
      ev,
      ev.parts.get(t.source.id)?.state as NamedState,
      t.d.ref('body', t.box, 'body', [], [indexItem(0) as Json]),
    );
    expect(measured(ev, own).volume).toBeCloseTo(1000, 6);
  });

  it('derives a library component and an assembly', () => {
    const lib = new Docs(3);
    const part = lib.part('Knob');
    const knob = part.box('8 mm', '8 mm', '8 mm');
    const component = lib.document({ part: { id: part.id } });

    const d = new Docs();
    const entry = d.embed(component);
    const peg = d.part('Peg');
    const pegBox = peg.box('2 mm', '2 mm', '20 mm');
    const a = d.assembly('Pair');
    const inst = a.instance({ part: { id: peg.id } }, { grounded: true, at: [10, 0, 0] });
    const host = d.part('Host');
    const fromLib = host.derive({ component: { value: d.val('c', { c: entry }) } }, { overrides: [] });
    const fromAsm = host.derive({ assembly: { id: a.id } }, { at: [0, 50, 0] });
    const ev = evaluate(d.document({ part: { id: host.id } }));
    expect(ev.pauses).toEqual([]);
    const state = ev.parts.get(host.id)?.state as NamedState;
    const libTop = measured(
      ev,
      one(ev, state, d.ref('face', knob, '+z', [{ op: { id: fromLib }, key: { derive: {} } }])),
    );
    expect(close(libTop.centroid, [0, 0, 4])).toBe(true);
    const asmTop = measured(
      ev,
      one(ev, state, d.ref('face', pegBox, '+z', [instanceStep(inst), { op: { id: fromAsm }, key: { derive: {} } }])),
    );
    expect(close(asmTop.centroid, [10, 50, 10])).toBe(true);
  });

  it('derives one of two bodies that share an imported shape, leaving the source as it was', () => {
    const imports = (items?: Json[]) => {
      const d = new Docs();
      const source = d.part('Source');
      const shim = {
        feature: (type: string, inputs: Json) => source.add(d.feature(type, inputs)),
        val: (text: string) => d.val(text),
        names: d.names,
      };
      const fixture = imported(shim as unknown as DocBuilder, k, [
        k.makeBox(10, 10, 10),
        k.translate(k.makeBox(4, 4, 4), 40, 0, 0),
      ]);
      const host = d.part('Host');
      const derive = host.derive({ part: { id: source.id } }, items ? { items } : {});
      return { d, source, host, derive, assets: fixture.assets };
    };
    const docOf = (t: ReturnType<typeof imports>) => ({
      ...t.d.document({ part: { id: t.host.id } }),
      assets: t.assets,
    });

    const whole = imports();
    const first = evaluate(docOf(whole));
    expect(first.pauses).toEqual([]);
    const sourceState = first.parts.get(whole.source.id)?.state as NamedState;
    const small = [...sourceState.entities.values()].find(
      (e) => e.kind === 'body' && (first.adapter.measures(e.key).volume as number) < 100,
    ) as NamedEntity;
    const record = writeRecord(small, sourceState, first.adapter);

    const one = imports([{ entity: record }]);
    for (const name of Object.values(first.names.toJson() as Json)) one.d.names.intern(name as never);
    const ev = evaluate(docOf(one));
    expect(ev.pauses).toEqual([]);
    const host = ev.parts.get(one.host.id);
    expect(host?.state.bodies.size).toBe(1);
    const [body] = [...(host?.state.entities.values() ?? [])].filter((e) => e.kind === 'body');
    expect(measured(ev, body as NamedEntity).volume).toBeCloseTo(64, 6);
    const source = ev.parts.get(one.source.id);
    expect(source?.state.bodies.size).toBe(2);
    expect(source?.shapes.size).toBe(1);
  });

  it('derives one body of two, and pauses a pick that is gone from the source', () => {
    const d = new Docs();
    const source = d.part('Source');
    const big = source.box('10 mm', '10 mm', '10 mm');
    const small = source.box('4 mm', '4 mm', '4 mm', [40, 0, 0]);
    const host = d.part('Host');
    const derive = host.derive(
      { part: { id: source.id } },
      { items: [d.ref('body', small, 'body', [], [indexItem(0) as Json])] },
    );
    const ev = evaluate(d.document({ part: { id: host.id } }));
    expect(ev.pauses).toEqual([]);
    const state = ev.parts.get(host.id)?.state as NamedState;
    expect(state.bodies.size).toBe(1);
    const step = { op: { id: derive }, key: { derive: {} } };
    const body = one(ev, state, d.ref('body', small, 'body', [step], [indexItem(0) as Json]));
    expect(measured(ev, body).volume).toBeCloseTo(64, 6);
    expect(() => one(ev, state, d.ref('body', big, 'body', [step], [indexItem(0) as Json]))).toThrow();

    const gone = new Docs();
    const src = gone.part('Source');
    src.box('10 mm', '10 mm', '10 mm');
    const h = gone.part('Host');
    const missing = h.derive(
      { part: { id: src.id } },
      { items: [gone.ref('body', gone.id('feat'), 'body', [], [indexItem(0) as Json])] },
    );
    const ev2 = evaluate(gone.document({ part: { id: h.id } }));
    expect(ev2.pauses).toEqual([{ feature: missing, message: 'a derived body is gone in its source' }]);
  });

  it('joins, cuts and intersects the host body with the derived bodies', () => {
    // The host's 20 mm cube centred on the origin; the source's 10 mm cube derived 10 mm up, half inside it.
    const hostWith = (op: 'join' | 'cut' | 'intersect', keep = false) => {
      const d = new Docs();
      const source = d.part('Source');
      const cube = source.box('10 mm', '10 mm', '10 mm');
      const host = d.part('Host');
      const own = host.box('20 mm', '20 mm', '20 mm');
      const derive = host.derive({ part: { id: source.id } }, { at: [0, 0, 10], op, keep });
      const ev = evaluate(d.document({ part: { id: host.id } }));
      expect(ev.pauses).toEqual([]);
      const state = ev.parts.get(host.id)?.state as NamedState;
      // The host body keeps its name through the operation.
      const body = one(ev, state, d.ref('body', own, 'body', [], [indexItem(0) as Json]));
      const step = { op: { id: derive }, key: { derive: {} } };
      const kept = () => one(ev, state, d.ref('body', cube, 'body', [step], [indexItem(0) as Json]));
      return { ev, state, volume: measured(ev, body).volume, kept };
    };
    const joined = hostWith('join');
    expect(joined.state.bodies.size).toBe(1);
    expect(joined.volume).toBeCloseTo(8000 + 500, 6);
    const cut = hostWith('cut');
    expect(cut.state.bodies.size).toBe(1);
    expect(cut.volume).toBeCloseTo(8000 - 500, 6);
    const common = hostWith('intersect');
    expect(common.state.bodies.size).toBe(1);
    expect(common.volume).toBeCloseTo(500, 6);
    // Kept tools: the derived body stays a body under its derived name, and a copy of it cuts.
    const keptCut = hostWith('cut', true);
    expect(keptCut.state.bodies.size).toBe(2);
    expect(keptCut.volume).toBeCloseTo(8000 - 500, 6);
    expect(measured(keptCut.ev, keptCut.kept()).volume).toBeCloseTo(1000, 6);
  });

  it('is copied by a pattern of features as its tool: a derive that cuts or joins, patterned, cuts or joins at each slot', () => {
    // The source's 10 mm cube derived 10 mm up into the host's 20 mm cube, half inside it, then patterned 30 mm along x.
    const patterned = (op: 'join' | 'cut') => {
      const d = new Docs();
      const source = d.part('Source');
      source.box('10 mm', '10 mm', '10 mm');
      const host = d.part('Host');
      host.box('80 mm', '20 mm', '20 mm', [30, 0, 0]);
      const derive = host.derive({ part: { id: source.id } }, { at: [0, 0, 10], op });
      host.add(
        d.feature('core.pattern', {
          of: { features: makeSet([{ object: { feature: { id: derive } } }]) },
          layout: {
            linear: {
              directions: [
                {
                  direction: { axis: { axis: d.val('"x"'), reversed: d.val('false') } },
                  count: d.val('2'),
                  spacing: { equal: { s: d.val('30 mm') } },
                },
              ],
            },
          },
          skip: makeSet([]),
          vary: [],
          operation: { op: d.val('"new"'), targets: { all: {} }, keepTools: d.flag(false) },
        }),
      );
      const ev = evaluate(d.document({ part: { id: host.id } }));
      expect(ev.pauses).toEqual([]);
      const state = ev.parts.get(host.id)?.state as NamedState;
      return {
        bodies: state.bodies.size,
        volume: [...state.bodies.keys()].reduce((v, b) => v + (ev.adapter.measures(b).volume as number), 0),
      };
    };
    expect(patterned('cut')).toEqual({ bodies: 1, volume: expect.closeTo(32000 - 2 * 500, 6) });
    expect(patterned('join')).toEqual({ bodies: 1, volume: expect.closeTo(32000 + 2 * 500, 6) });
  });

  it('stands the derived bodies on a face of the part, and follows the face when it moves', () => {
    // The host's box, a parameter wide, with the source's 10 mm cube derived onto its +x face.
    const build = (width: string) => {
      const d = new Docs();
      const source = d.part('Source');
      source.box('10 mm', '10 mm', '10 mm');
      const host = d.part('Host');
      const w = host.parameter('w', width);
      const own = host.box(w, '20 mm', '20 mm');
      host.derive({ part: { id: source.id } }, { frame: d.planeFrame(d.ref('face', own, '+x')) });
      const ev = evaluate(d.document({ part: { id: host.id } }));
      expect(ev.pauses).toEqual([]);
      const state = ev.parts.get(host.id)?.state as NamedState;
      const boxes = [...state.entities.values()]
        .filter((e) => e.kind === 'body')
        .map((e) => k.getBoundingBox(ev.adapter.handleOf(e.key)));
      return boxes.map((b) => (b.xmin + b.xmax) / 2).sort((a, b) => a - b);
    };
    // The cube is centred on the face's frame origin: the part origin projected onto the face.
    expect(build('20 mm')).toEqual([expect.closeTo(0, 6), expect.closeTo(10, 6)]);
    expect(build('30 mm')).toEqual([expect.closeTo(0, 6), expect.closeTo(15, 6)]);
  });

  it('cuts with a body seated on a face, leaving that face one face that a second derive still stands on', () => {
    // A bolt: an 8 mm head 2 mm tall over a 2 mm shank 6 mm long, the head's underside on its z 0.
    const d = new Docs();
    const source = d.part('Bolt');
    source.box('8 mm', '8 mm', '2 mm', [0, 0, 1]);
    source.box('2 mm', '2 mm', '6 mm', [0, 0, -3], 'join');
    const host = d.part('Plate');
    const plate = host.box('30 mm', '20 mm', '10 mm');
    const top = d.ref('face', plate, '+z');
    host.derive({ part: { id: source.id } }, { frame: d.planeFrame(top, { at: [-8, 0, 0] }), op: 'cut' });
    host.derive({ part: { id: source.id } }, { frame: d.planeFrame(top, { at: [8, 0, 0] }) });
    const ev = evaluate(d.document({ part: { id: host.id } }));
    expect(ev.pauses).toEqual([]);
    const state = ev.parts.get(host.id)?.state as NamedState;
    // The head only touches the plate: the top face keeps no seam round it, and loses only the shank's hole.
    const face = one(ev, state, top);
    expect(ev.adapter.measures(face.key).area).toBeCloseTo(30 * 20 - 2 * 2, 6);
    const plateBody = one(ev, state, d.ref('body', plate, 'body', [], [indexItem(0) as Json]));
    expect(measured(ev, plateBody).volume).toBeCloseTo(30 * 20 * 10 - 2 * 2 * 6, 6);
  });

  it('pauses a seated cut whose merged faces leave an invalid solid, running the merged cut once', () => {
    const d = new Docs();
    const source = d.part('Bolt');
    source.box('8 mm', '8 mm', '2 mm', [0, 0, 1]);
    source.box('2 mm', '2 mm', '6 mm', [0, 0, -3], 'join');
    const host = d.part('Plate');
    const plate = host.box('30 mm', '20 mm', '10 mm');
    host.derive({ part: { id: source.id } }, { frame: d.planeFrame(d.ref('face', plate, '+z')), op: 'cut' });
    // The kernel's merged cut reads as invalid; the bolt's own join is left as it is.
    const own = { booleanOp: k.booleanOp.bind(k), isValid: k.isValid.bind(k) };
    const merged = new Set<ShapeHandle>();
    let mergedCuts = 0;
    k.booleanOp = (op, args, tools, options) => {
      const out = own.booleanOp(op, args, tools, options);
      if (op === BooleanOp.Cut && options?.simplifyAngularTolerance !== undefined) {
        mergedCuts++;
        merged.add(out.result);
      }
      return out;
    };
    k.isValid = (h) => !merged.has(h) && own.isValid(h);
    try {
      const ev = evaluate(d.document({ part: { id: host.id } }));
      expect(ev.pauses.map((p) => p.message)).toEqual(['the kernel built an invalid solid cutting this body']);
      expect(mergedCuts).toBe(1);
    } finally {
      Object.assign(k, own);
    }
  });

  it('mates a joint origin of the source against a face of the host, and follows both', () => {
    // A 10 × 10 × h block (centred on its origin) with a "Mount" on its top face; a 60 × 60 × 4 plate.
    type Opts = {
      h?: string;
      plate?: string;
      flip?: boolean;
      at?: [number, number, number];
      turnZ?: number;
      width?: string;
      frame?: boolean;
    };
    const build = (o: Opts = {}) => {
      const d = new Docs();
      const source = d.part('Block');
      const h = source.parameter('h', '10 mm');
      const width = source.parameter('width', '10 mm');
      const block = source.box(width, '10 mm', h);
      const mount = d.id('jor');
      source.json.jointOrigins = [{ id: mount, name: 'Mount', frame: d.planeFrame(d.ref('face', block, '+z')) }];
      const host = d.part('Plate');
      const t = host.parameter('t', o.plate ?? '4 mm');
      const plate = host.box('60 mm', '60 mm', t);
      const overrides = [...(o.h ? [d.override(h, o.h)] : []), ...(o.width ? [d.override(width, o.width)] : [])];
      const feature = host.derive(
        { part: { id: source.id } },
        { overrides, frame: d.planeFrame(d.ref('face', plate, '+z'), { flip: o.flip, at: o.at, turnZ: o.turnZ }) },
      );
      const row = (host.json.timeline as Json[]).find((f) => f.id === feature) as Json;
      (row.inputs as Json).mate = o.frame
        ? { frame: d.planeFrame(d.ref('face', block, '+z')) }
        : { origin: { id: mount } };
      const doc = d.document({ part: { id: host.id } });
      const ev = evaluate(doc);
      expect(ev.pauses).toEqual([]);
      const state = ev.parts.get(host.id)?.state as NamedState;
      const boxes = [...state.entities.values()]
        .filter((e) => e.kind === 'body')
        .map((e) => k.getBoundingBox(ev.adapter.handleOf(e.key)))
        .map((b) => [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax].map((n) => Math.round(n * 1e6) / 1e6 + 0));
      return boxes.find((b) => b[3] - b[0] < 59) as number[];
    };
    // The mount meets the plate's top (z = 2): the block turned over, standing on the plate.
    expect(build()).toEqual([-5, -5, 2, 5, 5, 12]);
    // The plate thicker: its top moves, and the block with it.
    expect(build({ plate: '10 mm' })).toEqual([-5, -5, 5, 5, 5, 15]);
    // The block taller through an override: the mount moves with its top, and the block still stands on the plate.
    expect(build({ h: '20 mm' })).toEqual([-5, -5, 2, 5, 5, 22]);
    // Flipped, the z axes align: the block sinks into the plate from its top.
    expect(build({ flip: true })).toEqual([-5, -5, -8, 5, 5, 2]);
    // An offset along the face's normal, and a spin about it.
    expect(build({ at: [0, 0, 3] })).toEqual([-5, -5, 5, 5, 5, 15]);
    expect(build({ width: '20 mm', turnZ: 90 })).toEqual([-5, -10, 2, 5, 10, 12]);
    // The same mate given as a frame on the source's face.
    expect(build({ frame: true })).toEqual([-5, -5, 2, 5, 5, 12]);
  });

  it('refuses a part that derives from itself, and pauses a missing component', () => {
    const t = hosted();
    const sourceJson = (t.doc.parts as Json[])[0] as Json;
    const loop = t.d.feature('core.derive', {
      from: { part: { id: t.host.id } },
      instance: t.d.id('inst'),
      items: { all: {} },
      overrides: [],
      frame: t.d.fixedFrame(),
      operation: { op: t.d.val('"new"'), targets: { all: {} }, keepTools: t.d.flag(false) },
    });
    (sourceJson.timeline as Json[]).push(loop);
    const read = readDocument(t.doc);
    expect(read.refused).toBe(true);
    expect(read.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'cycle', message: expect.stringContaining('derives from itself') }),
    );

    const d = new Docs();
    const lib = d.id('lib');
    d.library.push({
      id: lib,
      kind: 'document',
      content: { missing: { name: 'Gone.cadjson' } },
      source: { local: {} },
      name: 'Gone',
    });
    const host = d.part('Host');
    const derive = host.derive({ component: { value: d.val('c', { c: lib }) } });
    const ev2 = evaluate(d.document({ part: { id: host.id } }));
    expect(ev2.pauses).toEqual([{ feature: derive, message: expect.stringContaining('missing') }]);
  });
});
