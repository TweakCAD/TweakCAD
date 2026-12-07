import { describe, expect, it } from 'vitest';
import type { Doc } from '@tweakcad/editor';
import type { Display } from '@tweakcad/worker/src/v2/service/types';
import { panelFaults } from './faults';

const doc = { parts: [{ id: 'part', timeline: [{ id: 'feat_old' }, { id: 'feat_other' }] }] } as unknown as Doc;
const display = (pauses: Display['pauses']) => ({ pauses }) as Display;
const pauses: Display['pauses'] = [
  { feature: 'feat_old', message: 'the fillet does not fit along 1 of its edges', entities: [7] },
  { feature: 'feat_other', message: 'the chamfer does not fit along 1 of its edges', entities: [9] },
  { feature: 'feat_new', message: 'the fillet does not fit along 2 of its edges', entities: [11, 12] },
];

describe('panelFaults', () => {
  it("names the edges of the edited feature's pause only", () => {
    expect(panelFaults(display(pauses), true, { kind: 'fillet', feature: 'feat_old' }, doc)).toEqual([7]);
  });

  it("names a new feature's edges: the one the document does not hold yet", () => {
    expect(panelFaults(display(pauses), true, { kind: 'fillet' }, doc)).toEqual([11, 12]);
  });

  it('names nothing without a panel, or when the display is not its preview', () => {
    expect(panelFaults(display(pauses), true, null, doc)).toEqual([]);
    expect(panelFaults(display(pauses), false, { kind: 'fillet', feature: 'feat_old' }, doc)).toEqual([]);
    expect(panelFaults(null, true, { kind: 'fillet' }, doc)).toEqual([]);
  });
});
