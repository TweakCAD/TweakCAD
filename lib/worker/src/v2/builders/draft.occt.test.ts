/**
 * Drafts on the real kernel: a block's side faces tilted about a neutral
 * plane, narrowing along the pull direction, or widening with it flipped.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel } from 'occt-wasm';
import { ladderOf, makeSet, readDocument, type NamedEntity } from '@tweakcad/format';
import { DocBuilder } from '../docBuilder';
import { evaluateDocument, type Evaluation } from '../evaluate';
import { box } from '../primitivesDocs';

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

function build(d: DocBuilder): Evaluation {
  const doc = d.document();
  const read = readDocument(JSON.parse(JSON.stringify(doc)));
  expect(read.diagnostics.filter((x) => x.severity !== 'ignore')).toEqual([]);
  const ev = evaluateDocument(doc, k);
  builds.push(ev);
  expect(ev.pauses).toEqual([]);
  return ev;
}

/** A face of a box primitive by its role (+x, −z, …). */
const faceRef = (d: DocBuilder, feature: string, role: string): Json => ({
  entity: {
    id: ladderOf({ kind: 'face', chain: [], feature, role, src: [] }, d.names),
    branch: [],
    side: [],
    nb: { set: [] },
    n: 1,
    snapshot: {},
  },
});

const SIDES = ['+x', '-x', '+y', '-y'];

/** A 20 × 20 × 10 block standing on the XY plane, its four sides drafted `angle` about `neutral`, pulled along its normal. */
function draftedBlock(neutral: (d: DocBuilder, block: string) => Json, angle: string, flip: boolean): DocBuilder {
  const d = new DocBuilder();
  const block = box(d, 20, 20, 10, { anchor: 'base' });
  const plane = neutral(d, block);
  d.feature('core.draft', {
    faces: makeSet(SIDES.map((role) => faceRef(d, block, role))),
    neutral: plane,
    pull: { normal: { ref: structuredClone(plane), reversed: d.val(String(flip)) } },
    angle: d.val(angle),
  });
  return d;
}

const bodies = (ev: Evaluation, d: DocBuilder) =>
  [...ev.parts.get(d.partId)!.state.entities.values()].filter((e) => e.kind === 'body');
const volume = (ev: Evaluation, d: DocBuilder) =>
  bodies(ev, d).reduce((sum, b: NamedEntity) => sum + (ev.adapter.measures(b.key).volume as number), 0);
/** A square frustum 10 high from a `bottom` square to a `top` one. */
const frustum = (bottom: number, top: number) => (10 / 3) * (bottom ** 2 + top ** 2 + bottom * top);
const lean = 10 * Math.tan((5 * Math.PI) / 180);

describe('draft of a block', { timeout: 60_000 }, () => {
  const xy = () => ({ standard: { name: 'xy' } });

  it('narrows the sides along the pull direction about the neutral plane', () => {
    const d = draftedBlock(xy, '5 deg', false);
    const ev = build(d);
    expect(bodies(ev, d)).toHaveLength(1);
    expect(volume(ev, d)).toBeCloseTo(frustum(20, 20 - 2 * lean), 3);
    const top = k.getBoundingBox([...ev.parts.get(d.partId)!.shapes.values()][0]!);
    expect(top.xmax).toBeCloseTo(10, 6);
  });

  it('widens them along the pull direction with the pull flipped', () => {
    const d = draftedBlock(xy, '5 deg', true);
    const ev = build(d);
    expect(volume(ev, d)).toBeCloseTo(frustum(20, 20 + 2 * lean), 3);
  });

  it('tilts about a picked face: the top stays and the block widens below it', () => {
    const d = draftedBlock((dd, block) => faceRef(dd, block, '+z'), '5 deg', false);
    const ev = build(d);
    expect(volume(ev, d)).toBeCloseTo(frustum(20 + 2 * lean, 20), 3);
    const flipped = draftedBlock((dd, block) => faceRef(dd, block, '+z'), '5 deg', true);
    expect(volume(build(flipped), flipped)).toBeCloseTo(frustum(20 - 2 * lean, 20), 3);
  });

  it('keeps the names of the faces it tilts', () => {
    const d = draftedBlock(xy, '5 deg', false);
    const ev = build(d);
    const faces = [...ev.parts.get(d.partId)!.state.entities.values()].filter((e) => e.kind === 'face');
    expect(faces).toHaveLength(6);
    const block = (faces[0] as NamedEntity).createdBy;
    const ladders = new Set(faces.map((f) => JSON.stringify(f.ladder)));
    for (const role of [...SIDES, '+z', '-z'])
      expect(ladders.has(JSON.stringify((faceRef(d, block, role).entity as Json).id)), role).toBe(true);
  });
});
