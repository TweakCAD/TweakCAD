import { describe, expect, it } from 'vitest';
import { parseExpression } from './parser';
import { negateExpression, printExpression, printTreeOf, textLiteral } from './printer';

const printed = (text: string, bound: string[] = []) =>
  printExpression(printTreeOf(parseExpression(text, bound), text));

/** A parse tree without its places in the text. */
function shape(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(shape);
  if (!node || typeof node !== 'object') return node;
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => key !== 'start' && key !== 'end' && key !== 'height')
      .map(([key, value]) => [key, shape(value)]),
  );
}

describe('printExpression', () => {
  it('prints a parsed expression back to text that parses to the same tree', () => {
    const cases = [
      '16.2 mm/sqrt(3)',
      '(a+b)*c',
      'a-(b-c)',
      'a-b-c',
      'a/(b*c)',
      '-(a+b)',
      '-a^2',
      '(-a)^2',
      'a^-b',
      'a^(b^c)',
      '(a < b) == true',
      'a > 10 mm ? a : 5 mm',
      '(c ? a : b) ? 1 : 2',
      'a || b && !c',
      '(a || b) && c',
      'max(a, 2 [mm/deg], -3)',
      'vector(1 mm, 2 mm, 3 mm).x',
      '(v + w).y',
      '"text" == name',
      'pi * 2 * 1.5e3 in',
      '2 mm^2',
    ];
    for (const text of cases) {
      const again = printed(text, ['a', 'b', 'c', 'v', 'w', 'name']);
      expect(shape(parseExpression(again, ['a', 'b', 'c', 'v', 'w', 'name'])), `${text} → ${again}`).toEqual(
        shape(parseExpression(text, ['a', 'b', 'c', 'v', 'w', 'name'])),
      );
    }
  });

  it('writes one space around binary operators and only the parentheses needed', () => {
    expect(printed('16.2 mm/sqrt( 3 )')).toBe('16.2 mm / sqrt(3)');
    expect(printed('((a+b))*c', ['a', 'b', 'c'])).toBe('(a + b) * c');
    expect(printed('(a*b)/c', ['a', 'b', 'c'])).toBe('a * b / c');
    expect(printed('a - (b + c)', ['a', 'b', 'c'])).toBe('a - (b + c)');
    expect(printed('5[mm/deg]')).toBe('5 [mm/deg]');
  });
});

describe('negateExpression', () => {
  it('puts a minus on, or takes a leading one off', () => {
    expect(negateExpression('2')).toBe('-2');
    expect(negateExpression('-2')).toBe('2');
    expect(negateExpression('teeth / 20', ['teeth'])).toBe('-(teeth / 20)');
    expect(negateExpression('-(teeth / 20)', ['teeth'])).toBe('teeth / 20');
    expect(negateExpression('-a * b', ['a', 'b'])).toBe('-(-a * b)');
    expect(negateExpression('0.1 [mm/deg]')).toBe('-0.1 [mm/deg]');
  });
});

describe('textLiteral', () => {
  it('writes any text as a literal that parses back to it, escaping only a quote and a backslash', () => {
    for (const value of ['R5', 'R5\t', 'say "hi"', 'C:\\parts', 'two\nlines', '', 'é ½ 🙂']) {
      const text = textLiteral(value);
      expect(parseExpression(text)).toMatchObject({ kind: 'text', value });
    }
    expect(textLiteral('a "b" \\c')).toBe('"a \\"b\\" \\\\c"');
  });
});
