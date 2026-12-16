import { createElement, isValidElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Actions, enterIsOk, PANEL_WIDTH, PanelCard, PickList, Select, WIDE_PANEL_WIDTH, XyzRow } from './panelKit';
import { POSITION_ROW } from './PrimitivePanel';
import { VIEW_CONTROLS_SPACE } from '../../components/ViewportToolbar';

const noop = () => undefined;

describe('panel layout', () => {
  it('gives every panel one width, and a wide one to a panel with a table', () => {
    const card = (wide: boolean) =>
      renderToStaticMarkup(createElement(PanelCard, { title: 'T', icon: null, onClose: noop, wide }, 'x'));
    expect(card(false)).toContain(`width:${PANEL_WIDTH}px`);
    expect(card(true)).toContain(`width:${WIDE_PANEL_WIDTH}px`);
  });

  it('ends above the view controls, so a click on Home or Fit never lands on the panel', () => {
    const html = renderToStaticMarkup(createElement(PanelCard, { title: 'T', icon: null, onClose: noop }, 'x'));
    expect(html).toContain(`max-height:calc(100% - ${12 + VIEW_CONTROLS_SPACE}px)`);
    // The controls' own height, its bottom margin and a gap.
    expect(VIEW_CONTROLS_SPACE).toBeGreaterThanOrEqual(12 + 38);
  });

  it('keeps Cancel and OK in view while a tall panel scrolls', () => {
    const html = renderToStaticMarkup(createElement(Actions, { onCancel: noop, onOk: noop }));
    expect(html).toContain('position:sticky');
    expect(html).toContain('bottom:0');
  });

  it('lets X, Y and Z fields share the panel width rather than a fixed narrow one', () => {
    const html = renderToStaticMarkup(
      createElement(XyzRow, { label: 'Centre', values: ['-60', '0', '0'], onChange: noop }),
    );
    expect(html).not.toContain('width:44px');
    expect(html).toContain('width:100%');
  });

  it('names the fields after the axes it is given', () => {
    const html = renderToStaticMarkup(
      createElement(XyzRow, { ...POSITION_ROW, values: ['0', '20', '15'], onChange: noop }),
    );
    expect(html).toContain('aria-label="Position on plane X"');
    expect(html).toContain('aria-label="Position on plane Y"');
    expect(html).toContain('aria-label="Position on plane Offset"');
    expect(html).not.toContain('>Z<');
    expect(html).toContain('plane&#x27;s own axes');
  });

  it('marks the one field a refusal names', () => {
    const inputs = (invalid: number | null) =>
      renderToStaticMarkup(
        createElement(XyzRow, { ...POSITION_ROW, values: ['0', 'sqrt(w)', '0'], onChange: noop, invalid }),
      )
        .split('<input')
        .slice(1);
    const marked = inputs(1);
    expect(marked.map((i) => i.includes('danger'))).toEqual([false, true, false]);
    expect(inputs(null).some((i) => i.includes('danger'))).toBe(false);
  });

  it('lets a dropdown take the row rather than truncating at a fixed width', () => {
    const html = renderToStaticMarkup(
      createElement(Select, {
        label: 'Configuration',
        value: 'a',
        options: [{ id: 'a', label: "Component's own (M6)" }],
        onChange: noop,
      }),
    );
    expect(html).not.toContain('max-width:150px');
  });
});

describe('Enter in a panel', () => {
  /** A stand-in for an element: what closest() finds above it, by selector. */
  const element = (above: Record<string, { pressed?: boolean }>) =>
    ({
      closest: (sel: string) =>
        above[sel]
          ? { hasAttribute: (name: string) => name === 'aria-pressed' && above[sel]?.pressed !== undefined }
          : null,
    }) as unknown as EventTarget;

  it('is OK on a toggle button, a check box or a field that does not take it', () => {
    expect(enterIsOk(element({ button: { pressed: false } }), false)).toBe(true);
    expect(enterIsOk(element({}), false)).toBe(true);
  });

  it('leaves Cancel, OK and remove buttons, text areas, and fields that took it', () => {
    expect(enterIsOk(element({ button: {} }), false)).toBe(false);
    expect(enterIsOk(element({ textarea: {} }), false)).toBe(false);
    expect(enterIsOk(element({}), true)).toBe(false);
  });

  it('marks the OK button for it', () => {
    expect(renderToStaticMarkup(createElement(Actions, { onCancel: noop, onOk: noop }))).toMatch(
      /<button[^>]*data-panel-ok=""[^>]*>OK<\/button>/,
    );
  });
});

describe('pick lists', () => {
  /** The first element of a rendered tree whose type is `type`. */
  const find = (node: ReactNode, type: string): { props: Record<string, unknown> } | null => {
    if (Array.isArray(node)) {
      for (const n of node as ReactNode[]) {
        const found = find(n, type);
        if (found) return found;
      }
      return null;
    }
    if (!isValidElement(node)) return null;
    const props = node.props as Record<string, unknown> & { children?: ReactNode };
    return node.type === type ? { props } : find(props.children, type);
  };

  it('makes a list cleared with its × the one the next click goes to', () => {
    const calls: string[] = [];
    const tree = PickList({
      label: 'Component 2',
      single: true,
      items: [{ label: 'Face of Gear:1' }],
      armed: false,
      onArm: () => calls.push('arm'),
      onRemove: (i) => calls.push(`remove ${i}`),
      empty: 'Click where it joins the first',
    });
    const remove = find(tree, 'button');
    (remove?.props.onClick as (e: { stopPropagation: () => void }) => void)({ stopPropagation: noop });
    expect(calls).toEqual(['remove 0', 'arm']);
  });
});
