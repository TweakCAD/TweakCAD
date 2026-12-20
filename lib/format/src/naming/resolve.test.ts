import { describe, expect, it } from 'vitest';
import { NameTable } from '../names';
import { addBox, FACE_ROLES, FakeKernel, type FakeBox } from './fakeKernel';
import type { OperationHistory, ShapeRef } from './facts';
import { startFeature } from './namer';
import { finest } from './names';
import { containsInOrder, resolve, writeRecord, type EntityRecord } from './resolve';
import { NamedState } from './state';

const F_BOX = 'feat_aaaaaaaaaaaaaaaaaaaaaaaaaa';
const F_LATER = 'feat_aeaqcaibaeaqcaibaeaqcaibae';

const empty = () => ({ kept: [], modified: new Map(), deleted: [], added: [] });
const fresh = (shape: ShapeRef): OperationHistory => ({
  result: shape,
  inputs: [],
  faces: empty(),
  edges: empty(),
  facesFromFace: new Map(),
  facesFromEdge: new Map(),
});

/** Boxes named in one feature, one role per face, so the boxes' faces share their names. */
function boxes(count: number) {
  const kernel = new FakeKernel();
  const names = new NameTable();
  const made: FakeBox[] = [];
  for (let i = 0; i < count; i++) {
    made.push(addBox(kernel, `box${i}`, 100 * (i + 1), [20 * i, 0, 0], [20 * i + 10, 10, 10]));
  }
  const namer = startFeature(NamedState.empty(), { feature: F_BOX, ordinal: 0 }, kernel, names);
  for (const box of made) {
    namer.step(fresh(box.shape), {
      outputs: FACE_ROLES.map((role) => ({ entity: box.faces[role], role, src: [] })),
      dividers: [],
    });
  }
  const state = namer.finish(made.map((box, i) => ({ solid: box.solid, from: { create: [{ index: i }] } })));
  // Faces a later feature made: their names exist in the table but nothing in `state` answers to them.
  const absent = ['blend-a', 'blend-b'].map((role) =>
    names.intern({ kind: 'face', chain: [], feature: { id: F_LATER }, role, src: [] }),
  );
  return { kernel, names, boxes: made, state, absent };
}

/** `record` as if picked with every neighbour a later feature's face. */
const laterNeighbours = (record: EntityRecord, absent: string[]): EntityRecord => ({
  ...record,
  nb: { set: absent },
  side: absent.map((of) => ({ of, sign: 1 as const })),
});

describe('resolve', () => {
  it('finds the one candidate when nothing in the state answers to its neighbour names', () => {
    const { kernel, boxes: made, state, absent } = boxes(1);
    const top = state.get(made[0]!.faces['+z'])!;
    const record = laterNeighbours(writeRecord(top, state, kernel), absent);
    expect(resolve(record, state, kernel)).toEqual({ outcome: 'same', entities: [top] });
  });

  it('still refuses a candidate sharing none of the neighbour names the state does answer to', () => {
    const { kernel, boxes: made, state, absent } = boxes(1);
    const top = state.get(made[0]!.faces['+z'])!;
    const bottom = finest(state.get(made[0]!.faces['-z'])!.ladder);
    const record = { ...laterNeighbours(writeRecord(top, state, kernel), absent), nb: { set: [bottom, ...absent] } };
    expect(resolve(record, state, kernel).outcome).toBe('ask');
  });

  it('ranks several candidates with every neighbour name absent, and lets geometry decide', () => {
    const { kernel, boxes: made, state, absent } = boxes(2);
    const top = state.get(made[0]!.faces['+z'])!;
    const other = state.get(made[1]!.faces['+z'])!;
    const written = writeRecord(top, state, kernel);
    expect(written.n).toBe(2);
    const record = laterNeighbours(written, absent);
    expect(resolve(record, state, kernel)).toEqual({ outcome: 'same', entities: [top] });
    const withoutGeometry = { ...record.snapshot };
    delete withoutGeometry.geometry;
    const found = resolve({ ...record, snapshot: withoutGeometry }, state, kernel);
    expect(found.outcome).toBe('ask');
    expect(found.outcome === 'ask' && [...found.suggestions].sort((a, b) => a.key - b.key)).toEqual(
      [top, other].sort((a, b) => a.key - b.key),
    );
  });

  it('stands the whole for a piece of a split in effect that did not divide the named entity', () => {
    const { kernel, boxes: made, state } = boxes(1);
    const top = state.get(made[0]!.faces['+z'])!;
    const side = [{ of: finest(state.get(made[0]!.faces['+y'])!.ladder), sign: 1 as const }];
    const record = { ...writeRecord(top, state, kernel), branch: [{ split: { id: F_LATER }, side }] };
    const splitElsewhere = new NamedState(state.entities, state.bodies, new Set([F_LATER]), state.producers);
    expect(resolve(record, splitElsewhere, kernel)).toEqual({ outcome: 'same', entities: [top] });
  });

  it('still holds a record to its piece when the split divided the named entity', () => {
    const { kernel, boxes: made, state } = boxes(1);
    const top = state.get(made[0]!.faces['+z'])!;
    const plusY = finest(state.get(made[0]!.faces['+y'])!.ladder);
    const piece = { ...top, branch: [{ split: F_LATER, side: [{ of: plusY, sign: -1 as const }] }] };
    const entities = new Map(state.entities);
    entities.set(top.key, piece);
    const divided = new NamedState(entities, state.bodies, new Set([F_LATER]), state.producers);
    const record = {
      ...writeRecord(top, state, kernel),
      branch: [{ split: { id: F_LATER }, side: [{ of: plusY, sign: 1 as const }] }],
    };
    expect(resolve(record, divided, kernel)).toEqual({ outcome: 'gone' });
  });

  it('tells tied pieces apart by their numbers only where both sides number one', () => {
    const side = [{ of: 'a', sign: 1 as const }];
    const entry = (piece?: number) => ({ split: F_LATER, side, ...(piece === undefined ? {} : { piece }) });
    expect(containsInOrder([entry(1)], [entry(1)])).toBe(true);
    expect(containsInOrder([entry(2)], [entry(1)])).toBe(false);
    expect(containsInOrder([entry(2)], [entry()])).toBe(true);
    expect(containsInOrder([entry()], [entry(1)])).toBe(true);
  });
});
