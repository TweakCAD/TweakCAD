/**
 * Shell on the real kernel, a face the kernel cannot offset: an egg (an
 * ellipse turned about Y) split at its equator. The kernel offsets the top
 * half; on the bottom half, whose curved face starts its parameter range at
 * the pole, its sharp-walled offset fails with no face too tight and no walls
 * meeting. The pause names that face.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OcctKernel } from 'occt-wasm';
import {
  ladderOf,
  makeSet,
  writeRecord,
  type EntityRecord,
  type Json,
  type NamedEntity,
  type Vec3,
} from '@tweakcad/format';
import { DocBuilder } from './docBuilder';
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

/** An egg 60 across and 76 tall about Y, split by the XZ plane into its two halves. */
function egg(): DocBuilder {
  const d = new DocBuilder();
  const s = d.sketch('xy', (x) => {
    x.curve('ellipse', { center: x.point(0, 0), majorEnd: x.point(0, 38), minorRadius: 30 });
    x.line(x.point(0, -43), x.point(0, 43));
  });
  const region = s.region([10, 0]);
  const revolve = d.feature('core.revolve', {
    profiles: makeSet([region]),
    axis: { along: { ref: { standard: { name: 'y' } }, reversed: d.val('false') } },
    sides: [{ full: {} }],
    thin: { solid: {} },
    operation: { op: d.val('"new"'), targets: { all: {} }, keepTools: d.val('false') },
  });
  const record = region.entity as EntityRecord;
  const src = (d.names.get(record.id[record.id.length - 1] as string) as { src: never }).src;
  const id = ladderOf({ kind: 'body', chain: [], feature: revolve, role: 'body', src }, d.names);
  d.feature('core.split', {
    targets: makeSet([{ entity: { id, branch: [], side: [], nb: { set: [] }, n: 1, snapshot: {} } }]),
    tool: { standard: { name: 'xz' } },
    keep: { both: {} },
  });
  return d;
}

/** The half below (`top` false) or above the equator: its body, its flat face and its curved face. */
function half(ev: Evaluation, d: DocBuilder, top: boolean) {
  const entities = [...ev.parts.get(d.partId)!.state.entities.values()];
  const box = (e: NamedEntity) => ev.adapter.measures(e.key).bbox as readonly [Vec3, Vec3];
  const above = (e: NamedEntity) => (top ? box(e)[1][1] > 1 : box(e)[0][1] < -1);
  const body = entities.find((e) => e.kind === 'body' && above(e)) as NamedEntity;
  const faces = entities.filter((e) => e.kind === 'face' && e.body === body.body);
  const flat = faces.find((e) => ev.adapter.measures(e.key).surface === 'plane') as NamedEntity;
  const curved = faces.find((e) => e !== flat) as NamedEntity;
  return { body, flat, curved };
}

/** The egg with the half's flat face removed by a 2 mm shell inside. */
function shelled(top: boolean): { ev: Evaluation; d: DocBuilder; curved: NamedEntity } {
  const d = egg();
  const first = evaluate(d);
  expect(first.pauses).toEqual([]);
  const state = first.parts.get(d.partId)!.state;
  const { body, flat, curved } = half(first, d, top);
  const record = (e: NamedEntity): Json => ({ entity: writeRecord(e, state, first.adapter) as unknown as Json });
  const [bodyRecord, flatRecord] = [record(body), record(flat)];
  for (const name of Object.values(first.names.toJson())) d.names.intern(name);
  d.feature('core.shell', {
    bodies: makeSet([bodyRecord]),
    remove: makeSet([flatRecord]),
    thickness: d.val('2 mm'),
    direction: d.val('"inside"'),
  });
  return { ev: evaluate(d), d, curved };
}

describe('shell of a face the kernel cannot offset', { timeout: 60_000 }, () => {
  it('hollows the top half of a split egg', () => {
    expect(shelled(true).ev.pauses).toEqual([]);
  });

  it('pauses on the bottom half naming its curved face, not the thickness', () => {
    const { ev, d } = shelled(false);
    expect(ev.pauses.map((p) => p.message)).toEqual(['the kernel cannot offset the curved face drawn red into a wall']);
    const named = ev.pauses[0]?.entities ?? [];
    expect(named).toHaveLength(1);
    // The face the pause names is the bottom half's curved face, in the state before the shell.
    const before = [...ev.parts.get(d.partId)!.state.entities.values()].find((e) => e.key === named[0]);
    expect(before?.kind).toBe('face');
    expect(ev.adapter.measures(named[0]!).surface).not.toBe('plane');
    expect((ev.adapter.measures(named[0]!).bbox as readonly [Vec3, Vec3])[0][1]).toBeCloseTo(-38, 3);
  });
});
