import type { GcsWrapper } from '@salusoft89/planegcs';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { ConstraintGlyphs } from './ConstraintGlyphs';
import { DimensionLabels, errorShift, leaveLabel } from './DimensionLabels';
import { SketchBrowser } from './SketchBrowser';
import { ToolOptions } from './ToolOptions';
import { SketchPalette } from './SketchPalette';
import { openTestSession, rowsOf } from './testKit';
import { loadTestSolver } from './testSetup';

let gcs: GcsWrapper;
beforeAll(async () => {
  gcs = await loadTestSolver();
});

const button = (html: string, label: string) =>
  new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`).exec(html)?.[0] ?? '';

describe('palette', () => {
  it('shows the tools with the active one pressed, and every constraint ready to choose before its geometry', () => {
    const t = openTestSession(gcs);
    t.session.setTool('line');
    t.click(10, 10);
    t.click(40, 12);
    t.session.setTool('select');
    t.session.select([rowsOf(t.inputs(), 'curves')[0]?.id as string]);
    const html = renderToStaticMarkup(<SketchPalette session={t.session} onFinish={() => undefined} />);
    for (const label of [
      'Select',
      'Line',
      'Rectangle',
      'Circle',
      '3-Point Arc',
      'Point',
      'Dimension',
      'Horizontal Dimension',
      'Vertical Dimension',
    ]) {
      expect(button(html, label), label).not.toBe('');
    }
    expect(button(html, 'Select')).toContain('aria-pressed="true"');
    expect(button(html, 'Line')).toContain('aria-pressed="false"');
    expect(button(html, 'Horizontal')).not.toContain('disabled');
    expect(button(html, 'Parallel')).not.toContain('disabled');
    expect(button(html, 'Parallel')).toContain('aria-pressed="false"');
    // The selected line carries its inferred horizontal constraint, listed for removal.
    expect(html).toContain('Delete constraint');
    // Its measures, under its name.
    expect(html).toMatch(
      />Line<\/div>.*>Start<\/span><span[^>]*>\(10\.0, 10\.0\)<.*>Length<\/span><span[^>]*>30\.0\d mm</,
    );
    expect(html).toContain('Finish Sketch');
    expect(html).not.toMatch(/coming soon|paused/i);
  });
});

describe('glyphs, browser and tool options', () => {
  it('shows a badge per constraint glyph, the rows with their measures, and the tool asking for its next click', () => {
    const t = openTestSession(gcs);
    t.session.setTool('rectangle');
    t.click(10, 10);
    t.click(40, 30);
    const glyphs = renderToStaticMarkup(
      <ConstraintGlyphs session={t.session} project={(p) => ({ x: p[0], y: -p[1] })} />,
    );
    expect(glyphs.match(/data-constraint=/g)).toHaveLength(4);
    const closed = renderToStaticMarkup(<SketchBrowser session={t.session} />);
    expect(closed).toContain('SKETCH BROWSER');
    expect(closed).toContain('aria-label="Under-constrained · 4 DOF"');
    expect(closed).not.toContain('Line 1');
    const browser = renderToStaticMarkup(<SketchBrowser session={t.session} startCollapsed={false} />);
    expect(browser).toContain('SKETCH BROWSER');
    expect(browser).toContain('4 degrees of freedom');
    expect(browser).toContain('Line 1');
    expect(browser).toContain('30 mm');
    expect(browser.match(/>Horizontal</g)).toHaveLength(2);
    // Each constraint row names what it holds.
    expect(browser).toMatch(/>Horizontal<span[^>]*> · Line 1</);
    expect(browser).toMatch(/>Vertical<span[^>]*> · Line 2</);
    expect(t.session.underDefinedHint()).toBe(
      'Sketch under-constrained: 4 DOF remaining. Undimensioned: Line 1, Line 2, Line 3, Line 4.',
    );
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 0);
    t.session.clearEditing();
    expect(t.session.underDefinedHint()).toBe(
      'Sketch under-constrained: 3 DOF remaining. Undimensioned: Line 2, Line 3, Line 4.',
    );
    // A fixed point's row gives its coordinates.
    t.session.select([rowsOf(t.inputs(), 'points')[0]?.id as string]);
    expect(t.session.applyConstraint('fix').ok).toBe(true);
    expect(t.session.browse().constraints.at(-1)).toMatchObject({ label: 'Fix', sub: '(10.0, 10.0)' });
    t.session.setTool('offset');
    const options = renderToStaticMarkup(<ToolOptions session={t.session} />);
    expect(options).toContain('Click a curve on the side to offset to');
    expect(options).toMatch(/aria-label="Distance"[^>]*value="5"/);
    // The Offset dialog: its direction, and OK waiting for a curve.
    expect(options).toContain('aria-label="Direction"');
    expect(options).toMatch(/<button[^>]*disabled=""[^>]*>OK<\/button>/);
    t.session.setSettings({ offsetDirection: 'two' });
    expect(renderToStaticMarkup(<ToolOptions session={t.session} />)).toContain('aria-label="Distance 2"');
    t.session.setTool('select');
    expect(renderToStaticMarkup(<ToolOptions session={t.session} />)).toBe('');
  });
});

describe('what takes a click over the view', () => {
  it('lets clicks through badges, labels and the tool prompt to the geometry while a tool is on; Select picks badges and labels', () => {
    const t = openTestSession(gcs);
    t.session.setTool('rectangle');
    t.click(10, 10);
    t.click(40, 30);
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 0);
    t.session.clearEditing();
    const project = (p: [number, number, number]) => ({ x: p[0], y: -p[1] });
    const glyphs = () => renderToStaticMarkup(<ConstraintGlyphs session={t.session} project={project} />);
    const labels = () => renderToStaticMarkup(<DimensionLabels session={t.session} project={project} />);
    const pointerEvents = (html: string, tag: RegExp) =>
      [...html.matchAll(tag)].map((m) => /pointer-events:(\w+)/.exec(m[0])?.[1]);
    const badge = /<button[^>]*data-constraint=[^>]*>/g;
    const label = /<button[^>]*>[^<]*mm<\/button>/g;
    // The Dimension tool is on: its prompt, the badges and the labels let clicks through.
    expect(pointerEvents(glyphs(), badge)).toEqual(['none', 'none', 'none', 'none']);
    expect(pointerEvents(labels(), /<button[^>]*>/g)).toEqual(['none']);
    const prompt = renderToStaticMarkup(<ToolOptions session={t.session} />);
    expect(prompt).toContain(t.session.getState().prompt as string);
    expect(/^<div style="[^"]*pointer-events:none/.test(prompt)).toBe(true);
    // A tool with a field: the prompt lets clicks through, the field takes them.
    t.session.setTool('fillet');
    expect(renderToStaticMarkup(<ToolOptions session={t.session} />)).toMatch(
      /<label style="[^"]*pointer-events:auto[^"]*"><span[^>]*>Radius/,
    );
    // The Radius field shows an expression as typed, and one that does not bind red with the reason.
    t.session.setLength('fillet', 'width * 0.1');
    expect(renderToStaticMarkup(<ToolOptions session={t.session} />)).toMatch(
      /aria-label="Radius" aria-invalid="false"[^>]*value="width \* 0\.1"/,
    );
    t.session.setLength('fillet', 'widht * 0.1');
    expect(renderToStaticMarkup(<ToolOptions session={t.session} />)).toMatch(
      /aria-label="Radius" aria-invalid="true" title="widht is not a parameter or named value here"/,
    );
    t.session.setTool('select');
    expect(pointerEvents(glyphs(), badge)).toEqual(['auto', 'auto', 'auto', 'auto']);
    expect(pointerEvents(labels(), label)).toEqual(['auto']);
  });
});

describe('dimension labels', () => {
  it('opens a dimension just placed for editing, and shows the others as buttons', () => {
    const t = openTestSession(gcs);
    t.session.setTool('line');
    t.click(10, 10);
    t.click(40, 10);
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 0);
    const render = () =>
      renderToStaticMarkup(<DimensionLabels session={t.session} project={(p) => ({ x: p[0], y: -p[1] })} />);
    // The value without its unit, the unit beside the field.
    expect(render()).toMatch(/<input[^>]*aria-label="Dimension value"[^>]*value="30"[^>]*\/><span[^>]*>mm<\/span>/);
    t.session.clearEditing();
    expect(render()).toContain('>30 mm</button>');
    expect(render()).not.toContain('Driven dimension');
  });

  it('writes changed text when the label is left by a click elsewhere, and keeps refused text open with the reason', () => {
    const t = openTestSession(gcs);
    t.session.setTool('line');
    t.click(10, 10);
    t.click(40, 10);
    t.session.setTool('dimension');
    t.click(25, 10);
    t.click(25, 0);
    const id = t.session.getState().editing as string;
    const shown = () => t.session.labels().find((l) => l.id === id)?.text;
    // Left as it opened: it closes and nothing is written.
    const before = t.inputs();
    expect(leaveLabel(t.session, id, '30', '30')).toEqual({ close: true });
    expect(t.inputs()).toBe(before);
    // Refused: it stays open with the reason, and the text typed is not lost.
    const refused = leaveLabel(t.session, id, 'widht + 1', '30');
    expect(refused).toEqual({ close: false, error: expect.stringContaining('widht is not a parameter') });
    expect(t.inputs()).toBe(before);
    // Changed: it is written as Enter writes it.
    expect(leaveLabel(t.session, id, '25', '30')).toEqual({ close: true });
    expect(t.inputs()).not.toBe(before);
    expect(shown()).toBe('25 mm');
  });
});

describe("a dimension's error box", () => {
  const view = { left: 0, right: 800 };
  it('stays put where it fits beside the palette', () => {
    expect(errorShift({ left: 300, right: 480 }, view, { left: 600, right: 800 })).toBe(0);
  });
  it('moves left out from under the palette, or back inside the view', () => {
    expect(errorShift({ left: 520, right: 700 }, view, { left: 600, right: 800 })).toBe(-104);
    expect(errorShift({ left: 700, right: 880 }, view, null)).toBe(-84);
  });
  it('never moves past the left edge of the view', () => {
    expect(errorShift({ left: 20, right: 900 }, view, null)).toBe(-20);
  });
});
