import { describe, expect, it } from 'vitest';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { standardDocument } from '../../lib/editor/src/testDocs';
import type { AiContext } from './context';
import { executeTool } from './executor';

function setup() {
  const { doc, ids } = standardDocument();
  const editor = new Editor(doc, { ids: seededIds(5) });
  const services = { editor, scheduler: { previewing: false }, app: { getState: () => ({ panel: null }) } };
  const ctx = { services } as unknown as AiContext;
  const transactions = { begin: () => undefined, end: () => undefined };
  const run = (name: string, input: unknown) => executeTool(name, input, { ctx, transactions });
  return { editor, run, part: ids.part };
}

describe('set_parameter', () => {
  it('writes the unit after a bare number beside a length, as a field does', async () => {
    const { editor, run, part } = setup();
    const result = await run('set_parameter', { name: 'inner', part, expression: 'width - 2' });
    expect(result).toMatchObject({ ok: true, value: { stored: 38 } });
    const tables = (editor.document.parts as Json[]).find((p) => p.id === part)?.parameters as Json[];
    const inner = tables.flatMap((t) => t.parameters as Json[]).find((p) => p.name === 'inner') as Json;
    expect(((inner.value as Json).def as Json).expr).toMatchObject({ text: 'width - 2 mm' });
  });

  it('refuses a unit name as a parameter name in words', async () => {
    const { run, part } = setup();
    const result = await run('set_parameter', { name: 'm', part, expression: 2, unit: 'none' });
    expect(result).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('"m" is a unit (metres) in expressions, so it cannot be a name') },
    });
  });
});
