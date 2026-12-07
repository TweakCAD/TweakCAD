import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SelectOther, steppedRow } from './SelectOther';

const none = () => undefined;

describe('the Select Other list', () => {
  it('lists each row by its label, nearest first as given', () => {
    const html = renderToStaticMarkup(
      <SelectOther
        rows={[
          { item: { key: 1 }, label: 'Face of Body 1' },
          { item: { key: 2 }, label: 'Profile of Sketch 2' },
          { item: { standard: 'xy' }, label: 'XY plane' },
        ]}
        at={{ x: 10, y: 20 }}
        onHover={none}
        onChoose={none}
        onClose={none}
      />,
    );
    expect([...html.matchAll(/role="option"[^>]*>([^<]*)</g)].map((m) => m[1])).toEqual([
      'Face of Body 1',
      'Profile of Sketch 2',
      'XY plane',
    ]);
  });

  it('steps through the rows with the arrow keys, wrapping round', () => {
    expect(steppedRow(-1, 3, 'ArrowDown')).toBe(0);
    expect(steppedRow(2, 3, 'ArrowDown')).toBe(0);
    expect(steppedRow(-1, 3, 'ArrowUp')).toBe(2);
    expect(steppedRow(0, 3, 'ArrowUp')).toBe(2);
    expect(steppedRow(1, 0, 'ArrowDown')).toBe(-1);
  });
});
