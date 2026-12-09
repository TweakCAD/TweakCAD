import { describe, expect, it } from 'vitest';
import { linkConflicts } from './linkChains';

const link = (id: string, a: string, b: string, ratio: number) => ({ id, a, b, ratio });

describe('motion link chains', () => {
  it('finds a link that a chain of earlier links contradicts, with the chain and the ratio it gives', () => {
    // Sun → carrier 1/4, carrier → planet −3: sun → planet is −3/4 through them.
    const train = [link('g1', 'sun', 'carrier', 1 / 4), link('g2', 'carrier', 'planet', -3)];
    expect(linkConflicts([...train, link('g3', 'sun', 'planet', -1)])).toEqual(
      new Map([['g3', { through: ['g1', 'g2'], ratio: -0.75 }]]),
    );
    // The same chain read backwards: planet → sun is −4/3.
    expect(linkConflicts([...train, link('g3', 'planet', 'sun', -1)]).get('g3')?.ratio).toBeCloseTo(-4 / 3, 12);
    // A link the chain agrees with is redundant, not a conflict; unconnected links are free.
    expect(linkConflicts([...train, link('g3', 'sun', 'planet', -0.75)])).toEqual(new Map());
    expect(linkConflicts([...train, link('g3', 'ring', 'planet', 2)])).toEqual(new Map());
  });

  it('judges each link against the ones before it only, the first one kept', () => {
    const out = linkConflicts([link('a', 'x', 'y', 2), link('b', 'y', 'x', 3), link('c', 'y', 'x', 0.5)]);
    expect([...out.keys()]).toEqual(['b']);
  });
});
