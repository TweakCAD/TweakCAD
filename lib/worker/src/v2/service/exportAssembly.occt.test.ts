/**
 * An assembly exported as STEP keeps its tree: one product per part, placed
 * once per instance, so a part used twice is stored once.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel, type LabelTag } from 'occt-wasm';
import type { Json } from '../context';
import { Docs } from '../assemblyDocs';
import { EvaluationService } from './service';

let k: OcctKernel;
let service: EvaluationService;

beforeAll(async () => {
  k = await OcctKernel.init();
  service = new EvaluationService(k);
});
afterAll(() => {
  service.release();
  k.releaseAll();
});

describe('STEP export of an assembly', { timeout: 60_000 }, () => {
  it('writes one product per part and one placed occurrence per instance', () => {
    const d = new Docs();
    const base = d.part('Base');
    base.box('40 mm', '40 mm', '10 mm');
    const pin = d.part('Pin');
    pin.box('4 mm', '4 mm', '20 mm');
    const a = d.assembly('Fixture');
    a.instance({ part: { id: base.id } }, { grounded: true });
    a.instance({ part: { id: pin.id } }, { at: [10, 10, 10], grounded: true });
    a.instance({ part: { id: pin.id } }, { at: [-10, 10, 10], turnZ: 45, grounded: true });
    const display = service.evaluate(d.document({ assembly: { id: a.id } }));
    expect(display.pauses).toEqual([]);

    const step = new TextDecoder().decode(service.exportFile('step', { assembly: a.id }));
    const xcaf = k.importXCAFFromSTEP(step);
    try {
      const [root] = xcaf.getRoots();
      expect(xcaf.getLabelInfo(root as number).name).toBe('Fixture');
      const children = xcaf.getChildren(root as number);
      expect(children.map((c) => xcaf.getLabelInfo(c).name)).toEqual(['Base (1)', 'Pin (2)', 'Pin (3)']);
      const prototypes = children.map((c) => xcaf.getReferredLabel(c));
      expect(prototypes[1]).toBe(prototypes[2]);
      expect(prototypes[0]).not.toBe(prototypes[1]);
      expect(xcaf.getLabelInfo(prototypes[1] as number).name).toBe('Pin');
      const at = xcaf.getLocation(children[2] as number);
      expect([at[3], at[7], at[11]].map((v) => Math.round(v as number))).toEqual([-10, 10, 10]);
    } finally {
      xcaf.close();
    }
    // The pin's solid is written once.
    expect(step.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(2);
    const whole = k.importStep(step);
    expect(k.getVolume(whole)).toBeCloseTo(40 * 40 * 10 + 2 * 4 * 4 * 20, 6);
    k.release(whole);
  });
});

describe('STEP export of an assembly with a part of several bodies', { timeout: 60_000 }, () => {
  it('writes the part as a sub-assembly of its bodies, with their names and colours and a face colour', () => {
    const d = new Docs();
    const bracket = d.part('Bracket');
    const left = bracket.box('10 mm', '10 mm', '10 mm');
    const right = bracket.box('10 mm', '10 mm', '10 mm', [20, 0, 0]);
    const style = (target: Json, properties: Record<string, string>) =>
      (bracket.json.attributes as Json[]).push({
        id: d.id('attr'),
        target,
        properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, d.val(JSON.stringify(v))])),
      });
    style({ object: { feature: { id: left } } }, { name: 'Left', color: '#ff0000' });
    style({ object: { feature: { id: right } } }, { color: '#0000ff' });
    style(d.ref('face', right, '+z'), { color: '#00ff00' });
    const pin = d.part('Pin');
    pin.box('4 mm', '4 mm', '20 mm');
    const a = d.assembly('Fixture');
    a.instance({ part: { id: bracket.id } }, { grounded: true });
    a.instance({ part: { id: pin.id } }, { at: [10, 10, 10], grounded: true });
    a.instance({ part: { id: bracket.id } }, { at: [0, 30, 0], turnZ: 90, grounded: true });
    const display = service.evaluate(d.document({ assembly: { id: a.id } }));
    expect(display.pauses).toEqual([]);

    const step = new TextDecoder().decode(service.exportFile('step', { assembly: a.id }));
    const xcaf = k.importXCAFFromSTEP(step);
    const rgb = (label: number) => {
      const info = xcaf.getLabelInfo(label as LabelTag);
      return info.hasColor ? info.color.map((c) => Math.round(c * 255)) : null;
    };
    try {
      const [root] = xcaf.getRoots();
      const children = xcaf.getChildren(root as LabelTag);
      expect(children.map((c) => xcaf.getLabelInfo(c).name)).toEqual(['Bracket (1)', 'Pin (2)', 'Bracket (3)']);
      const prototypes = children.map((c) => xcaf.getReferredLabel(c) as LabelTag);
      expect(prototypes[2]).toBe(prototypes[0]);
      const part = prototypes[0] as LabelTag;
      expect(xcaf.getLabelInfo(part).name).toBe('Bracket');
      expect(xcaf.getLabelInfo(part).isAssembly).toBe(true);
      const bodies = xcaf.getChildren(part).map((c) => xcaf.getReferredLabel(c) as LabelTag);
      expect(bodies.map((b) => xcaf.getLabelInfo(b).name)).toEqual(['Left', 'Body 2']);
      expect(bodies.map(rgb)).toEqual([
        [255, 0, 0],
        [0, 0, 255],
      ]);
      expect(xcaf.getSubShapes(bodies[0] as LabelTag)).toEqual([]);
      expect(xcaf.getSubShapes(bodies[1] as LabelTag).map(rgb)).toEqual([[0, 255, 0]]);
      expect(xcaf.getLabelInfo(prototypes[1] as LabelTag).name).toBe('Pin');
      expect(xcaf.getLabelInfo(prototypes[1] as LabelTag).isAssembly).toBe(false);
    } finally {
      xcaf.close();
    }
    // Each body is written once, however often its part is placed.
    expect(step.match(/MANIFOLD_SOLID_BREP/g)).toHaveLength(3);
    const whole = k.importStep(step);
    expect(k.getVolume(whole)).toBeCloseTo(2 * 2 * 10 * 10 * 10 + 4 * 4 * 20, 6);
    k.release(whole);
  });
});

describe('purchased and reference parts', { timeout: 60_000 }, () => {
  it('leaves them out of an assembly export unless asked, and counts them in the bill of materials', () => {
    const d = new Docs();
    const base = d.part('Base');
    base.box('40 mm', '40 mm', '10 mm');
    const pin = d.part('Pin');
    pin.box('4 mm', '4 mm', '20 mm');
    const board = d.part('Board');
    board.box('20 mm', '20 mm', '2 mm');
    const mark = (part: { id: string; json: Record<string, unknown> }, kind: string) =>
      (part.json.attributes as unknown[]).push({
        id: d.id('attr'),
        target: { object: { part: { id: part.id } } },
        properties: { bom: d.val(JSON.stringify(kind)) },
      });
    mark(pin, 'purchased');
    mark(board, 'reference');
    const a = d.assembly('Fixture');
    a.instance({ part: { id: base.id } }, { grounded: true });
    a.instance({ part: { id: pin.id } }, { at: [10, 10, 10], grounded: true });
    a.instance({ part: { id: pin.id } }, { at: [-10, 10, 10], grounded: true });
    a.instance({ part: { id: board.id } }, { at: [0, 0, 30], grounded: true });
    const display = service.evaluate(d.document({ assembly: { id: a.id } }));
    expect(display.pauses).toEqual([]);

    const volume = (bytes: Uint8Array) => {
      const shape = k.importStep(new TextDecoder().decode(bytes));
      const v = k.getVolume(shape);
      k.release(shape);
      return v;
    };
    const both = { leaveOut: ['purchased', 'reference'] as ('purchased' | 'reference')[] };
    expect(volume(service.exportFile('step', { assembly: a.id }, both))).toBeCloseTo(40 * 40 * 10, 6);
    expect(volume(service.exportFile('step', { assembly: a.id }))).toBeCloseTo(
      40 * 40 * 10 + 2 * 4 * 4 * 20 + 20 * 20 * 2,
      6,
    );
    // A binary STL holds 50 bytes a triangle after its 84-byte header: a box has 12.
    expect(service.exportFile('stl', { assembly: a.id }, both).byteLength).toBe(84 + 12 * 50);
    expect(service.exportFile('stl', { assembly: a.id }, { leaveOut: ['reference'] }).byteLength).toBe(
      84 + 3 * 12 * 50,
    );
    expect(service.exportFile('stl', { assembly: a.id }).byteLength).toBe(84 + 4 * 12 * 50);
    // A purchased part exported on its own is written.
    expect(service.exportFile('stl', { part: pin.id }).byteLength).toBe(84 + 12 * 50);

    expect(service.billOfMaterials(a.id)).toEqual(service.billOfMaterials());
    expect(service.billOfMaterials().map((l) => [l.name, l.kind, l.quantity, l.library])).toEqual([
      ['Base', 'normal', 1, false],
      ['Pin', 'purchased', 2, false],
      ['Board', 'reference', 1, false],
    ]);
  });
  it('names BOM lines of a component by its designation, one line per variant', () => {
    const lib = new Docs(4);
    const pin = lib.part('Dowel pin');
    const length = pin.parameter('length', '10 mm');
    pin.box('4 mm', '4 mm', length);
    pin.json.properties = {
      designation: { type: 'text', value: lib.val(JSON.stringify('Ø4 × {length} dowel pin — ISO 8734')) },
    };
    const d = new Docs();
    const entry = d.embed(lib.document({ part: { id: pin.id } }));
    const a = d.assembly('Fixture');
    const of = { component: { value: d.val('c', { c: entry }) } };
    a.instance(of, { grounded: true, overrides: [d.override(length, '25 mm')] });
    a.instance(of, { grounded: true, at: [10, 0, 0], overrides: [d.override(length, '25 mm')] });
    a.instance(of, { grounded: true, at: [20, 0, 0], overrides: [d.override(length, '35 mm')] });
    const display = service.evaluate(d.document({ assembly: { id: a.id } }));
    expect(display.pauses).toEqual([]);
    expect(service.billOfMaterials().map((l) => [l.name, l.quantity])).toEqual([
      ['Ø4 × 25 dowel pin — ISO 8734', 2],
      ['Ø4 × 35 dowel pin — ISO 8734', 1],
    ]);
    expect(display.definitions.map((x) => x.designation).sort()).toEqual([
      'Ø4 × 25 dowel pin — ISO 8734',
      'Ø4 × 35 dowel pin — ISO 8734',
    ]);
  });
});
