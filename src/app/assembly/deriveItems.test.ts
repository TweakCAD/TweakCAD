import { describe, expect, it } from 'vitest';
import type { SourceBody } from '@tweakcad/worker/src/v2/service/types';
import { ALL_ITEMS, bodyGroups, insertedItems, itemsOf, toggleGroup } from './deriveItems';
import { insertedDerive } from './insertBodies';

const body = (name: string, id: string, visible = true): SourceBody => ({
  name,
  opacity: 1,
  visible,
  picked: { reference: { entity: { id: [id] } }, names: { [id]: { name: id } } },
});

// A motor and the five bodies of its hidden Fit.
const listed = [body('Motor', 'm'), ...['a', 'b', 'c', 'd', 'e'].map((id) => body('Fit', id, false))];

describe('derive items', () => {
  it('groups the source bodies by name, every one chosen under all', () => {
    expect(bodyGroups(listed, ALL_ITEMS.items)).toEqual([
      { name: 'Motor', count: 1, visible: true, chosen: true },
      { name: 'Fit', count: 5, visible: false, chosen: true },
    ]);
  });

  it('chooses one name by its references, with their names, and every name as all', () => {
    const fit = itemsOf(listed, new Set(['Fit']));
    expect(((fit.items.items as { set: unknown[] }).set ?? []).length).toBe(5);
    expect(Object.keys(fit.names).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(bodyGroups(listed, fit.items).map((g) => g.chosen)).toEqual([false, true]);
    expect(itemsOf(listed, new Set(['Motor', 'Fit']))).toEqual(ALL_ITEMS);
  });

  it('keeps the last chosen name', () => {
    const groups = bodyGroups(listed, itemsOf(listed, new Set(['Motor'])).items);
    expect(toggleGroup(listed, groups, 'Motor', false)).toBeNull();
    expect(toggleGroup(listed, groups, 'Fit', true)).toEqual(ALL_ITEMS);
  });

  it('inserts the bodies a component shows, or for a cut the ones it hides', () => {
    const chosen = (items: { items: Record<string, unknown> }) => bodyGroups(listed, items.items).map((g) => g.chosen);
    expect(chosen(insertedItems(listed, 'new'))).toEqual([true, false]);
    expect(chosen(insertedItems(listed, 'join'))).toEqual([true, false]);
    expect(chosen(insertedItems(listed, 'cut'))).toEqual([false, true]);
    // A component with nothing hidden, or nothing shown, brings in every body.
    const shown = [body('Bracket', 'x'), body('Gusset', 'y')];
    expect(insertedItems(shown, 'cut')).toEqual(ALL_ITEMS);
    expect(insertedItems(shown, 'new')).toEqual(ALL_ITEMS);
    expect(insertedItems([body('Fit', 'z', false)], 'new')).toEqual(ALL_ITEMS);
  });

  it('finds the derive an insert adds, and none for an instance', () => {
    const feature = { id: 'feat_1', type: 'core.derive' };
    expect(insertedDerive([{ type: 'addLibraryEntry' } as never, { type: 'addFeature', feature } as never])).toBe(
      'feat_1',
    );
    expect(insertedDerive([{ type: 'addAssemblyRow' } as never])).toBeNull();
  });
});
