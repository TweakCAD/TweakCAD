import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { allBodiesText, TargetBodies } from './TargetBodies';

const none = () => undefined;

describe('the target bodies list', () => {
  it('says all bodies when none is hidden', () => {
    expect(allBodiesText(false, { names: [], hidden: true })).toBe('All bodies');
    expect(allBodiesText(true, { names: [], hidden: true })).toBe('All bodies; click the bodies to act on');
  });

  it('names the hidden bodies an operation on all bodies leaves out', () => {
    expect(allBodiesText(false, { names: ['Body 1'], hidden: true })).toBe('All bodies except Body 1 (hidden)');
    expect(allBodiesText(true, { names: ['Body 1', 'Body 3'], hidden: true })).toBe(
      'All bodies except Body 1, Body 3 (hidden); click the bodies to act on',
    );
    const html = renderToStaticMarkup(
      <TargetBodies
        targets={[]}
        leftOut={{ names: ['Body 1'], hidden: true }}
        armed={false}
        onArm={none}
        onChange={none}
      />,
    );
    expect(html).toContain('All bodies except Body 1 (hidden)');
  });

  it("names an edited feature's stored bodies without calling them hidden", () => {
    expect(allBodiesText(false, { names: ['Body 1', 'Body 2'], hidden: false })).toBe(
      'All bodies except Body 1, Body 2',
    );
  });
});
