import { describe, expect, it } from 'vitest';
import { sameItem, type SelectionItem } from '../selection';
import { measuredItems, measureSelections, readSelection } from './measure';

describe('Measure selections', () => {
  const same = (a: number, b: number) => a === b;
  it('fill Selection 1 on the first click and Selection 2 on the second, without a modifier key', () => {
    const one = measureSelections<number>([], 7, same);
    expect(one).toEqual([7]);
    expect(measureSelections(one, 9, same)).toEqual([7, 9]);
  });

  it('drop a selection clicked again, start over on a third, and ignore a click on nothing', () => {
    expect(measureSelections([7, 9], 7, same)).toEqual([9]);
    expect(measureSelections([7, 9], 9, same)).toEqual([7]);
    expect(measureSelections([7, 9], 4, same)).toEqual([4]);
    expect(measureSelections([7, 9], null, same)).toEqual([7, 9]);
  });
});

describe('Measure in an assembly', () => {
  const inst = (index: number) => ({ assembly: 'asm_a', index });
  it("takes picks on instances, and tells one instance's face from the same face of another", () => {
    const items: SelectionItem[] = [{ key: 4, instance: inst(0) }, { standard: 'xy' }, { key: 4, instance: inst(1) }];
    const held = measuredItems(items);
    expect(held).toEqual([
      { key: 4, instance: inst(0) },
      { key: 4, instance: inst(1) },
    ]);
    const first = held.slice(0, 1);
    expect(measureSelections(first, { key: 4, instance: inst(1) }, sameItem)).toEqual(held);
    expect(measureSelections(held, { key: 4, instance: inst(0) }, sameItem)).toEqual([{ key: 4, instance: inst(1) }]);
  });
});

describe('Reading a selection', () => {
  const area = { value: 12, quantity: 'area' };
  it('reads each selection, and settles with a message rather than waiting when a call fails', async () => {
    const answering = { measure: (kind: string) => Promise.resolve(kind === 'area' ? area : { pause: 'no radius' }) };
    expect(await readSelection(answering, [{ key: 4 }], ['face'])).toEqual({
      own: [{ list: [{ kind: 'area', label: 'Area', value: 12, unit: 'mm²' }], body: [] }],
      results: [],
    });
    const failing = { measure: () => Promise.reject(new Error('No exact data')) };
    expect(await readSelection(failing, [{ key: 4 }, { key: 5 }], ['face', 'edge'])).toEqual({
      own: [],
      results: [],
      failed: { message: 'The selection could not be measured', detail: 'No exact data' },
    });
  });
});
