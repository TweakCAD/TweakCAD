/** What the sketch session tests share: a document with an empty sketch, a host, and pointer events. */
import * as THREE from 'three';
import type { GcsWrapper } from '@salusoft89/planegcs';
import { readDocument } from '@tweakcad/format';
import { Editor, seededIds, type Json } from '@tweakcad/editor';
import { PLACEMENT_TEXT, TestDoc } from '../../lib/editor/src/testDocs';
import type { FrameDisplay } from '@tweakcad/worker/src/v2/service/types';
import { SCENE_PALETTES } from '../app/theme/scene';
import type { SketchHost, SketchPointer, SketchScene } from './host';
import { sketchInputs } from './rows';
import { SketchSession } from './session';

/** A document with one part holding one empty sketch on the xy plane, and parameters `width` (part) and `gap` (document). */
export function sketchDocument(): { doc: Json; part: string; feature: string; t: TestDoc } {
  const t = new TestDoc();
  t.parameters.push(t.table('Document', [t.parameter('gap', '5 mm')]));
  const part = t.part('Part 1');
  (part.parameters as Json[]).push(t.table('Part 1', [t.parameter('width', '40 mm')]));
  const inputs: Json = {
    frame: {
      attach: {
        support: [{ standard: { name: 'xy' } }],
        mode: t.val('"plane"'),
        offset: t.val(PLACEMENT_TEXT),
        flip: t.flag(false),
      },
    },
    points: [],
    curves: [],
    constraints: [],
    regions: [],
    retired: [],
    text: [],
  };
  const feature = t.feature('core.sketch', inputs, 'Sketch 1');
  (part.timeline as Json[]).push(feature);
  return { doc: t.document(), part: part.id as string, feature: feature.id as string, t };
}

export interface TestSession {
  editor: Editor;
  session: SketchSession;
  host: SketchHost & { renders: number };
  /** The sketch's rows in the document now. */
  inputs: () => Json;
  /** Presses and releases the left button at a point. */
  click: (u: number, v: number, options?: Partial<SketchPointer>) => void;
  move: (u: number, v: number) => void;
  down: (u: number, v: number, options?: Partial<SketchPointer>) => void;
  up: (u: number, v: number) => void;
  /** Presses a key, with Shift held, auto-repeating or typed into an element when the options say so. */
  key: (key: string, options?: { shiftKey?: boolean; repeat?: boolean; target?: { tagName?: string } }) => boolean;
}

/** Millimetres per pixel the tests' pointer events report. */
export const PIXEL = 0.1;

/** The light theme's sketch colours and the default grid size. */
export const TEST_SCENE: SketchScene = { palette: SCENE_PALETTES.light.sketchEditing, gridSize: 200 };

export function openTestSession(
  gcs: GcsWrapper,
  doc?: Json,
  part?: string,
  feature?: string,
  frame?: FrameDisplay,
): TestSession {
  const made = doc && part && feature ? { doc, part, feature } : sketchDocument();
  const editor = new Editor(made.doc, { ids: seededIds(7) });
  const host = {
    editor,
    part: made.part,
    feature: made.feature,
    frame: frame ?? { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], normal: [0, 0, 1] },
    group: new THREE.Group(),
    renders: 0,
    requestRender() {
      host.renders++;
    },
    scene: () => TEST_SCENE,
    onSceneChange: () => () => undefined,
  } satisfies SketchHost & { renders: number };
  const session = new SketchSession(host, gcs);
  const event = (
    type: SketchPointer['type'],
    u: number,
    v: number,
    options: Partial<SketchPointer> = {},
  ): SketchPointer => ({
    type,
    uv: [u, v],
    pixel: PIXEL,
    button: 0,
    shift: false,
    ctrl: false,
    alt: false,
    ...options,
  });
  return {
    editor,
    session,
    host,
    inputs: () => sketchInputs(editor.document, made.part, made.feature) as Json,
    click: (u, v, options) => {
      session.pointer(event('down', u, v, options));
      session.pointer(event('up', u, v, options));
    },
    move: (u, v) => {
      session.pointer(event('move', u, v));
    },
    down: (u, v, options) => {
      session.pointer(event('down', u, v, options));
    },
    up: (u, v) => {
      session.pointer(event('up', u, v));
    },
    key: (key, options = {}) =>
      session.key({
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        target: null,
        ...options,
      } as unknown as KeyboardEvent),
  };
}

/** Whether the editor's document reads with no refusals. */
export function readsClean(editor: Editor): boolean {
  return !readDocument(editor.document).refused;
}

export const rowsOf = (inputs: Json, table: string): Json[] => (inputs[table] as Json[]) ?? [];

export function pointXY(inputs: Json, id: string): [number, number] {
  const p = rowsOf(inputs, 'points').find((r) => r.id === id);
  if (!p) throw new Error(`no point ${id}`);
  return [p.x as number, p.y as number];
}

/**
 * The half-profile of a knob's cap (hand test L-31) on xy, as the lane drew
 * it before its height was dimensioned: the outer top at `top`, the inner
 * top 2 mm under it (`top` parameter), the skirt and flange below, every
 * width dimensioned, the height not yet. Part parameters `od` 60, `h` 20,
 * `top` 2, `wall` 3. Points: `outerTop` (on the y axis), `innerTop` (on the
 * y axis), `innerCorner` (above the base, at the inner wall). With
 * `height`, the outer top is dimensioned `h` from the origin (a Dim V).
 */
export function knobDocument(
  drawnTop: number,
  options: { height?: boolean } = {},
): {
  doc: Json;
  part: string;
  feature: string;
  t: TestDoc;
  points: { outerTop: string; innerTop: string; innerCorner: string };
  parameters: { h: string };
} {
  const t = new TestDoc();
  const part = t.part('Part 1');
  const [od, h, top, wall] = [
    t.parameter('od', '60 mm'),
    t.parameter('h', '20 mm'),
    t.parameter('top', '2 mm'),
    t.parameter('wall', '3 mm'),
  ];
  (part.parameters as Json[]).push(t.table('Part 1', [od, h, top, wall]));
  const at: [number, number][] = [
    [0, drawnTop],
    [30, drawnTop],
    [30, 3],
    [33, 3],
    [33, 0],
    [27, 0],
    [27, drawnTop - 2],
    [0, drawnTop - 2],
  ];
  const points = at.map(([x, y]) => t.point(x, y));
  const pid = (i: number) => points[i]?.id as string;
  const lines = at.map((_, i) => t.line(pid(i), pid((i + 1) % at.length)));
  const lid = (i: number) => lines[i]?.id as string;
  const on = () => ({ active: t.flag(true) });
  const axis = (name: 'x' | 'y') => ({ sketchStandard: { name } });
  const pointOn = (i: number, name: 'x' | 'y') => ({
    id: t.id('con'),
    kind: 'pointOnCurve',
    ...on(),
    point: { point: { id: pid(i) } },
    curve: axis(name),
  });
  const along = (kind: 'horizontal' | 'vertical', i: number) => ({
    id: t.id('con'),
    kind,
    ...on(),
    of: { curve: { id: lid(i) } },
  });
  const distance = (a: number, b: number, text: string, refs: Record<string, string>, solved: number) => ({
    id: t.id('con'),
    kind: 'distance',
    ...on(),
    a: { point: { id: pid(a) } },
    b: { point: { id: pid(b) } },
    value: t.val(text, refs),
    solved,
    label: { auto: {} },
  });
  const constraints = [
    pointOn(0, 'y'),
    along('horizontal', 0),
    along('vertical', 1),
    along('horizontal', 2),
    pointOn(4, 'x'),
    along('vertical', 3),
    pointOn(5, 'x'),
    along('vertical', 5),
    pointOn(7, 'y'),
    along('horizontal', 6),
    distance(0, 1, 'od/2', { od: od.id as string }, 30),
    distance(6, 7, 'od/2-wall', { od: od.id as string, wall: wall.id as string }, 27),
    distance(2, 3, '3 mm', {}, 3),
    distance(7, 0, 'top', { top: top.id as string }, 2),
    distance(3, 4, '3 mm', {}, 3),
    ...(options.height
      ? [
          {
            id: t.id('con'),
            kind: 'distanceY',
            ...on(),
            a: { sketchStandard: { name: 'origin' } },
            b: { point: { id: pid(0) } },
            value: t.val('h', { h: h.id as string }),
            solved: drawnTop,
            label: { auto: {} },
          },
        ]
      : []),
  ];
  const inputs: Json = {
    frame: {
      attach: {
        support: [{ standard: { name: 'xy' } }],
        mode: t.val('"plane"'),
        offset: t.val(PLACEMENT_TEXT),
        flip: t.flag(false),
      },
    },
    points,
    curves: lines,
    constraints,
    regions: [],
    retired: [],
    text: [],
  };
  const feature = t.feature('core.sketch', inputs, 'Sketch 1');
  (part.timeline as Json[]).push(feature);
  return {
    doc: t.document(),
    part: part.id as string,
    feature: feature.id as string,
    t,
    points: { outerTop: pid(0), innerTop: pid(7), innerCorner: pid(6) },
    parameters: { h: h.id as string },
  };
}
