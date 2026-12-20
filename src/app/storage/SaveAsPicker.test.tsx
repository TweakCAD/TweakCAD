import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SaveAsPicker } from './SaveAsPicker';

describe('the Save as dialog', () => {
  it('is titled Save as, since Save writes to the file it picks from then on', () => {
    const html = renderToStaticMarkup(
      <SaveAsPicker
        open
        docName="Bracket"
        saas={{ kind: 'unavailable', reason: 'offline' }}
        onClose={() => undefined}
        onPickDisk={() => undefined}
        onPickCloud={() => undefined}
        onRequestSignIn={() => undefined}
      />,
    );
    expect(html).toMatch(/<h2[^>]*>Save as<\/h2>/);
    expect(html).not.toContain('copy');
  });
});
