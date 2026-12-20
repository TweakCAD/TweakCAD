import { describe, expect, it } from 'vitest';
import type { Written } from './commit';
import type { PlacementEdit } from './componentEdit';
import { PlacementDraft } from './placementDraft';

const edit = (z: string): PlacementEdit => ({ position: ['7.5', '-12', z], rotation: ['0', '0', '0'] });

/** A Move panel's instance: its stored placement changes when a write lands; writes wait until `land` is called. */
function scene(refuse = false) {
  let stored = '0';
  const writes: string[] = [];
  const waiting: (() => void)[] = [];
  const shown: { typed: string | null; busy: boolean }[] = [];
  const draft = new PlacementDraft(
    (id) => `${id}:${stored}`,
    (_id, e) =>
      new Promise<Written>((resolve) => {
        writes.push(e.position[2]);
        waiting.push(() => {
          if (refuse) return resolve({ ok: false, message: 'The position is in numbers of mm' });
          stored = e.position[2];
          resolve({ ok: true });
        });
      }),
    (typing, busy) => shown.push({ typed: typing?.edit.position[2] ?? null, busy }),
  );
  const land = async () => {
    waiting.shift()?.();
    await new Promise((r) => setTimeout(r, 0));
  };
  return {
    draft,
    writes,
    shown,
    land,
    drag: (z: string) => {
      stored = z;
    },
  };
}

describe('a placement typed in the Move panel', () => {
  it('is written when the field is left, and then shows as stored', async () => {
    const s = scene();
    s.draft.type('link2', edit('4'));
    const placed = s.draft.place();
    expect(s.writes).toEqual(['4']);
    await s.land();
    await placed;
    expect(s.draft.current).toBeNull();
    expect(s.shown.at(-1)).toEqual({ typed: null, busy: false });
  });

  it('typed while another is written, is written after it and not dropped', async () => {
    const s = scene();
    s.draft.type('link2', edit('4'));
    const first = s.draft.place();
    // Tab to the next field and type there while the first write runs, then leave it.
    s.draft.type('link2', edit('9'));
    void s.draft.place();
    expect(s.writes).toEqual(['4']);
    await s.land();
    expect(s.draft.current?.edit.position[2]).toBe('9');
    expect(s.writes).toEqual(['4', '9']);
    await s.land();
    await first;
    expect(s.draft.current).toBeNull();
  });

  it('is not written once the instance has moved by a drag or an undo', async () => {
    const s = scene();
    s.draft.type('link2', edit('4'));
    s.drag('2');
    await s.draft.place();
    expect(s.writes).toEqual([]);
  });

  it('stays typed when the write is refused', async () => {
    const s = scene(true);
    s.draft.type('link2', edit('4'));
    const placed = s.draft.place();
    await s.land();
    await placed;
    expect(s.draft.current?.edit.position[2]).toBe('4');
  });
});
