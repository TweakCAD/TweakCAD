import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RevolveAngles } from './RevolvePanel';
import type { RevolveExtent } from './revolve';

/** Panel rows: each is a div whose first child is its label. */
const rows = (html: string) => html.split(/<div style="[^"]*"><span/).length - 1;
const fields = (html: string) => [...html.matchAll(/<input[^>]*aria-label="([^"]*)"[^>]*>/g)].map((m) => m[0]);

describe('the Revolve panel', () => {
  const shown = (extent: RevolveExtent) =>
    renderToStaticMarkup(
      <RevolveAngles
        extent={extent}
        angle="90"
        second="30"
        onChange={() => undefined}
        onEnter={() => undefined}
        invalid={false}
      />,
    );

  it('keeps one angle row for every extent, so the rows below stay where they were', () => {
    const extents: RevolveExtent[] = ['angle', 'symmetric', 'twoSides', 'full', 'kept'];
    for (const extent of extents) expect(rows(shown(extent))).toBe(1);
  });

  it('shows Full as a whole turn it does not edit, and Two sides as both sides on the row', () => {
    const [full] = fields(shown('full'));
    expect(full).toContain('value="360"');
    expect(full).toContain('disabled');
    const sides = fields(shown('twoSides'));
    expect(sides).toHaveLength(2);
    expect(sides[0]).toContain('value="90"');
    expect(sides[1]).toContain('aria-label="Side 2"');
    expect(sides[1]).toContain('value="30"');
    expect(fields(shown('angle'))[0]).not.toContain('disabled');
  });
});
