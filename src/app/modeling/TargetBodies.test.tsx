import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { allBodiesText, TargetBodies } from './TargetBodies';

const none = () => undefined;

describe('the target bodies list', () => {
  it('says all bodies when none is hidden', () => {
    expect(allBodiesText(false, [])).toBe('All bodies');
    expect(allBodiesText(true, [])).toBe('All bodies; click the bodies to act on');
  });

  it('names the hidden bodies an operation on all bodies leaves out', () => {
    expect(allBodiesText(false, ['Body 1'])).toBe('All bodies except Body 1 (hidden)');
    expect(allBodiesText(true, ['Body 1', 'Body 3'])).toBe(
      'All bodies except Body 1, Body 3 (hidden); click the bodies to act on',
    );
    const html = renderToStaticMarkup(
      <TargetBodies targets={[]} leftOut={['Body 1']} armed={false} onArm={none} onChange={none} />,
    );
    expect(html).toContain('All bodies except Body 1 (hidden)');
  });
});
