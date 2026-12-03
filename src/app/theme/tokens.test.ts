import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { T, tint } from './tokens';

const css = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8');

/** The custom properties a CSS block defines. */
function defined(block: string): string[] {
  return [...block.matchAll(/--tc-([a-z0-9-]+)\s*:/g)].map((m) => m[1]!);
}

describe('tokens', () => {
  it('every name in T is defined in the light theme, and nothing else is', () => {
    const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));
    const names = Object.values(T).map((v) => /^var\(--tc-([a-z0-9-]+)\)$/.exec(v)![1]!);
    expect(new Set(defined(root))).toEqual(new Set(names));
    expect(names.length).toBe(new Set(names).size);
  });

  it('every theme block defines the same names as the light theme', () => {
    const blocks = [...css.matchAll(/\[data-theme='([a-z-]+)'\]\s*\{([^}]*)\}/g)];
    expect(blocks.map((b) => b[1])).toEqual(['light', 'graphite', 'navy']);
    const root = css.slice(css.indexOf(':root'), css.indexOf('}', css.indexOf(':root')));
    for (const [, , body] of blocks) expect(new Set(defined(body!))).toEqual(new Set(defined(root)));
  });

  it('tints mix a colour over transparency', () => {
    expect(tint('#22c55e', 10)).toBe('color-mix(in srgb, #22c55e 10%, transparent)');
  });
});
