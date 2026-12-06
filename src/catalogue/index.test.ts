import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Editor, loadDocument, seededIds, type Json } from '@tweakcad/editor';
import { bomOf } from '../app/attributes';
import { candidateOf } from '../app/assembly/commit';
import { embedDocument, insertComponentCommands } from '../app/assembly/library';
import { newDocument } from '../app/document';
import { CATALOGUE, catalogueDocument, searchCatalogue } from '.';

const here = new URL('./', import.meta.url);

describe('the bundled catalogue', () => {
  it('has an entry, a document and a thumbnail for each part, and nothing else', () => {
    const files = readdirSync(here).filter((f) => f.endsWith('.cadjson'));
    const thumbs = readdirSync(new URL('./thumbnails/', here));
    const slugs = CATALOGUE.map((e) => e.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(files.sort()).toEqual(slugs.map((s) => `${s}.cadjson`).sort());
    expect(thumbs.sort()).toEqual(slugs.map((s) => `${s}.webp`).sort());
    for (const e of CATALOGUE) expect(e.thumbnailUrl, e.slug).toBeTruthy();
  });

  it.each(CATALOGUE.map((e) => [e.slug]))(
    '%s loads, is Purchased with a designation and a Mount, and inserts into a part',
    async (slug) => {
      const read = await catalogueDocument(slug);
      expect(read).not.toBeNull();
      expect(read!.version).toMatch(/^[0-9a-f]{16}$/);
      const loaded = loadDocument(read!.text);
      if (!loaded.ok) throw new Error(loaded.message);
      const doc = loaded.document;
      const root = ((doc.root as Json).part as Json).id as string;
      const part = (doc.parts as Json[]).find((p) => p.id === root)!;
      expect(bomOf(doc, root)).toBe('purchased');
      expect((part.properties as Json).designation).toBeDefined();
      expect(((part.jointOrigins as Json[] | undefined) ?? []).map((o) => o.name)).toContain('Mount');

      const ids = seededIds(7);
      const host = new Editor(newDocument({ ids, name: 'Host' }), { ids });
      const into = ((host.document.parts as Json[])[0] as Json).id as string;
      const embedded = embedDocument(doc, slug, host.newId('lib'), {
        catalogue: { id: slug, version: read!.version, policy: 'pinned' },
      });
      const checked = candidateOf(host.document, insertComponentCommands(host, embedded, { part: into }, [], 'new'));
      if (!checked.ok) throw new Error(checked.message);
    },
  );

  it('gives a part the same version each time it is read', async () => {
    const a = await catalogueDocument('nema-17-stepper');
    const b = await catalogueDocument('nema-17-stepper');
    expect(a!.version).toBe(b!.version);
    expect(await catalogueDocument('no-such-part')).toBeNull();
  });

  it('searches every word in names, descriptions, categories, standards and tags', () => {
    expect(searchCatalogue('').length).toBe(CATALOGUE.length);
    expect(searchCatalogue('nema 17').map((e) => e.slug)).toEqual(['nema-17-stepper']);
    expect(searchCatalogue('ISO').map((e) => e.slug)).toEqual([
      'iso-4017-hex-bolt',
      'iso-4032-hex-nut',
      'iso-8734-dowel-pin',
    ]);
    expect(searchCatalogue('raspberry pi').length).toBe(3);
    expect(searchCatalogue('fans').map((e) => e.category)).toEqual(['Fans', 'Fans']);
    expect(searchCatalogue('teapot')).toEqual([]);
  });
});
