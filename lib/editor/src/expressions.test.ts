import { describe, expect, it } from 'vitest';
import { bindExpression, fieldMessage, freeValueName, visibleNames, withDefaultUnit } from './expressions';
import type { Json } from './rows';
import { standardDocument } from './testDocs';

const LENGTH = { type: 'number', quantity: 'length' } as const;

describe('bindExpression', () => {
  it('says why a value is refused in words, never where in the text', () => {
    const { doc, ids } = standardDocument();
    const scope = { part: ids.part, feature: ids.extrude2 };
    const refused = (text: string) => {
      const bound = bindExpression(doc, scope, text, LENGTH);
      return bound.ok ? null : bound.message;
    };
    // A length is needed: a square root of a length, or a length times a length, is not one.
    expect(refused('sqrt(width)')).toMatch(/^sqrt cannot take a scalar of length/);
    expect(refused('width * width')).toBe('a length is needed here, not an area');
    for (const text of ['sqrt(width)', 'width * width', 'nope * 2', '3 +']) expect(refused(text)).not.toMatch(/offset/);
  });

  it('leads the refusal of a field with its name, once', () => {
    expect(fieldMessage('Distance', 'a length is needed here, not an area')).toBe(
      'Distance: a length is needed here, not an area',
    );
    expect(fieldMessage('Height', 'Height is outside its range')).toBe('Height is outside its range');
  });

  it('binds parameters of the part and the document, and earlier named values', () => {
    const { doc, ids } = standardDocument();
    const scope = { part: ids.part, feature: ids.extrude2 };
    const names = visibleNames(doc, scope);
    expect(names.get('width')).toEqual({ parameter: { id: ids.width } });
    expect(names.get('height')).toEqual({ parameter: { id: ids.height } });
    expect(names.get('depth')).toEqual({ value: { id: ids.depth } });

    const bound = bindExpression(doc, scope, ' width / 2 + depth ', LENGTH);
    expect(bound).toEqual({
      ok: true,
      def: {
        expr: {
          text: 'width / 2 + depth',
          grammar: 1,
          refs: { width: { parameter: { id: ids.width } }, depth: { value: { id: ids.depth } } },
        },
      },
      // The selected configuration row sets height to 10 mm, so depth is 10 mm.
      stored: 30,
    });
  });

  it("binds an assembly's own parameters in its scope, with the document's", () => {
    const { doc, ids, t } = standardDocument();
    const asm = (doc.assemblies as Json[]).find((a) => a.id === ids.assembly) as Json;
    const gap = t.parameter('gap', '15 mm');
    asm.parameters = [{ id: t.id('tbl'), name: 'Assembly', parameters: [gap] }];
    const names = visibleNames(doc, { part: ids.assembly, feature: '' });
    expect(names.get('gap')).toEqual({ parameter: { id: gap.id } });
    expect(names.get('width')).toEqual({ parameter: { id: ids.width } });
    expect(names.has('depth')).toBe(false);
    expect(bindExpression(doc, { part: ids.assembly, feature: '' }, 'gap * 2', LENGTH)).toMatchObject({
      ok: true,
      stored: 30,
    });
  });

  it('does not see named values of later features, or the value being edited', () => {
    const { doc, ids } = standardDocument();
    expect(visibleNames(doc, { part: ids.part, feature: ids.sketch }).has('depth')).toBe(false);
    expect(visibleNames(doc, { part: ids.part, feature: ids.extrude, self: ids.depth }).has('depth')).toBe(false);
    const refused = bindExpression(doc, { part: ids.part, feature: ids.sketch }, 'depth * 2', LENGTH);
    expect(refused).toEqual({ ok: false, message: 'depth is not a parameter or named value here' });
  });

  describe('a bare number beside a length or an angle', () => {
    function setup() {
      const { doc, ids, t } = standardDocument();
      const table = (doc.parameters as Json[])[0] as Json;
      const extra = [
        t.parameter('tilt', '30 deg', { quantity: 'angle' }),
        t.parameter('cols', '4', { quantity: 'ratio' }),
        t.parameter('load', '2 kg', { quantity: 'mass' }),
      ];
      table.parameters = [...(table.parameters as Json[]), ...extra];
      return { doc, scope: { part: ids.part, feature: ids.sketch } };
    }
    const ANGLE = { type: 'number', quantity: 'angle' } as const;
    const RATIO = { type: 'number', quantity: 'ratio' } as const;
    const written = (b: ReturnType<typeof bindExpression>) =>
      b.ok ? [(b.def.expr as Json).text as string, b.stored] : b.message;

    it('takes the unit of the quantity beside it, written into the text', () => {
      const { doc, scope } = setup();
      expect(written(bindExpression(doc, scope, 'cols*width-0.2', LENGTH))).toEqual(['cols * width - 0.2 mm', 159.8]);
      expect(written(bindExpression(doc, scope, '(width - 1) * 2 + 3', LENGTH))).toEqual([
        '(width - 1 mm) * 2 + 3 mm',
        81,
      ]);
      expect(written(bindExpression(doc, scope, 'width + -0.5', LENGTH))).toEqual(['width + -0.5 mm', 39.5]);
      expect(written(bindExpression(doc, scope, 'width > 10 ? width : 5', LENGTH))).toEqual([
        'width > 10 mm ? width : 5 mm',
        40,
      ]);
      expect(written(bindExpression(doc, scope, 'max(width, 50)', LENGTH))).toEqual(['max(width, 50 mm)', 50]);
      expect(written(bindExpression(doc, scope, 'tilt + 15', ANGLE))).toEqual(['tilt + 15 deg', 45]);
    });

    it('gives an operand with no unit made with bare numbers the unit as a whole expression takes it', () => {
      const { doc, scope } = setup();
      const at = (b: ReturnType<typeof bindExpression>) => (b.ok ? [(b.def.expr as Json).text, b.stored] : b.message);
      // A hex key's hole: a product of bare numbers beside a length.
      const [text, stored] = at(bindExpression(doc, scope, '4*1.155+2*width', LENGTH)) as [string, number];
      expect(text).toBe('4 mm * 1.155 + 2 * width');
      expect(stored).toBeCloseTo(4 * 1.155 + 80, 12);
      expect(at(bindExpression(doc, scope, 'width - 10/4', LENGTH))).toEqual(['width - 10 mm / 4', 37.5]);
      expect(at(bindExpression(doc, scope, 'cols*2 + width', LENGTH))).toEqual(['cols * 2 mm + width', 48]);
      expect(at(bindExpression(doc, scope, 'tilt + 90/2', ANGLE))).toEqual(['tilt + 90 deg / 2', 75]);
      // A unitless operand with no number to carry the unit is not guessed at.
      expect(at(bindExpression(doc, scope, 'cols + width', LENGTH))).toBe(
        '+ needs one type and quantity, not scalar of ratio and scalar of length',
      );
    });

    it('leaves factors, exponents, ratios and written units as they are', () => {
      const { doc, scope } = setup();
      expect(written(bindExpression(doc, scope, 'width * 2 / 4', LENGTH))).toEqual(['width * 2 / 4', 20]);
      expect(written(bindExpression(doc, scope, 'cols - 1', RATIO))).toEqual(['cols - 1', 3]);
      expect(written(bindExpression(doc, scope, 'width - 0.5 in', LENGTH))).toEqual(['width - 0.5 in', 27.3]);
      expect(written(bindExpression(doc, scope, 'cols * 2 + 1', RATIO))).toEqual(['cols * 2 + 1', 9]);
    });

    it("gives a whole expression with no unit the field's unit", () => {
      const { doc, scope } = setup();
      const LEAD = { type: 'number', quantity: 'lead' } as const;
      const at = (b: ReturnType<typeof bindExpression>) => (b.ok ? [(b.def.expr as Json).text, b.stored] : b.message);
      const [text, stored] = at(bindExpression(doc, scope, '16.2/sqrt(3)', LENGTH)) as [string, number];
      expect(text).toBe('16.2 mm / sqrt(3)');
      expect(stored).toBeCloseTo(16.2 / Math.sqrt(3), 12);
      expect(at(bindExpression(doc, scope, '-(10 + 4) / 2', LENGTH))).toEqual(['-(10 mm + 4 mm) / 2', -7]);
      expect(at(bindExpression(doc, scope, 'cols > 2 ? 90 : 45', ANGLE))).toEqual(['cols > 2 ? 90 deg : 45 deg', 90]);
      expect(at(bindExpression(doc, scope, 'cols / 2', LENGTH))).toEqual(['cols / 2 * 1 mm', 2]);
      expect(at(bindExpression(doc, scope, 'width / height', LENGTH))).toEqual(['width / height * 1 mm', 4]);
      expect(at(bindExpression(doc, scope, 'sqrt(cols) + cols', LENGTH))).toEqual(['(sqrt(cols) + cols) * 1 mm', 6]);
      const [lead, perDegree] = at(bindExpression(doc, scope, '1.25/360', LEAD)) as [string, number];
      expect(lead).toBe('1.25 [mm/deg] / 360');
      expect(perDegree).toBeCloseTo(1.25 / 360, 15);
      // A ratio field keeps its ratio; a quantity with no field unit is still refused in words.
      expect(at(bindExpression(doc, scope, '16.2/sqrt(3)', RATIO))).toEqual(['16.2/sqrt(3)', 16.2 / Math.sqrt(3)]);
      expect(at(bindExpression(doc, scope, '2 / 4', { type: 'number', quantity: 'mass' }))).toBe(
        'a mass is needed here, not a number with no unit',
      );
    });

    it('names the unit to write where it gives none itself', () => {
      const { doc, scope } = setup();
      expect(written(bindExpression(doc, scope, 'load + 1', { type: 'number', quantity: 'mass' }))).toBe(
        '1 has no unit: use 1 g?',
      );
    });
  });

  it('refuses bad text and the wrong quantity with a plain message', () => {
    const { doc, ids } = standardDocument();
    const scope = { part: ids.part, feature: ids.sketch };
    expect(bindExpression(doc, scope, '', LENGTH)).toEqual({ ok: false, message: 'Type a value' });
    expect(bindExpression(doc, scope, '2 *', LENGTH).ok).toBe(false);
    expect(bindExpression(doc, scope, '30 deg', LENGTH).ok).toBe(false);
    expect(bindExpression(doc, scope, '30 deg', { type: 'number', quantity: 'angle' })).toMatchObject({
      ok: true,
      stored: 30,
    });
  });

  it('binds a measured value, which has no result before the geometry is evaluated', () => {
    const { doc, ids, t } = standardDocument();
    const part = (doc.parts as Json[])[0] as Json;
    const measured = {
      id: t.id('val'),
      name: 'm1',
      def: { measure: { kind: 'area', of: [{ standard: { name: 'xy' } }] } },
    };
    const measure = {
      id: t.id('feat'),
      type: 'core.measure',
      typeVersion: 1,
      name: 'Measure 1',
      suppressed: t.flag(false),
      frozen: { live: {} },
      command: { alone: {} },
      inputs: { values: [measured] },
    };
    (part.timeline as Json[]).push(measure);
    const bound = bindExpression(doc, { part: ids.part, feature: measure.id }, 'm1 / 1 mm', LENGTH);
    expect(bound).toMatchObject({
      ok: true,
      stored: null,
      def: { expr: { refs: { m1: { value: { id: measured.id } } } } },
    });
    // Other values are still evaluated: a wrong quantity is refused.
    expect(bindExpression(doc, { part: ids.part, feature: measure.id }, 'width * 1 mm', LENGTH).ok).toBe(false);
  });

  it('finds a free value name', () => {
    const { doc, ids } = standardDocument();
    expect(freeValueName(doc, ids.part, 'd')).toBe('d1');
    const part = (doc.parts as Json[])[0] as Json;
    const sketch = (part.timeline as Json[])[0] as Json;
    for (const c of (sketch.inputs as Json).constraints as Json[]) (c.value as Json).name = 'd1';
    expect(freeValueName(doc, ids.part, 'd')).toBe('d2');
    expect(freeValueName(doc, ids.part, 'height')).toBe('height1');
  });
});

describe('withDefaultUnit', () => {
  it('puts the field unit on a bare number and leaves anything else as written', () => {
    expect(withDefaultUnit(' 20 ', 'mm')).toBe('20 mm');
    expect(withDefaultUnit('-1.5e2', 'deg')).toBe('-1.5e2 deg');
    expect(withDefaultUnit('20 in', 'mm')).toBe('20 in');
    expect(withDefaultUnit('width / 2', 'mm')).toBe('width / 2');
  });
});
