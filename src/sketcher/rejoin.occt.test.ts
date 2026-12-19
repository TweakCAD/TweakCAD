/**
 * Curves that divide an extruded sketch region, drawn and deleted in the
 * sketch session, then built on the kernel: a divided region still extrudes
 * whole, and once the dividing curve is deleted its pieces merge back, so the
 * extrude builds the rejoined region. A region bounded only by the deleted
 * curve is gone, and its extrude pauses.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { GcsWrapper } from '@salusoft89/planegcs';
import { OcctKernel } from 'occt-wasm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Json } from '@tweakcad/editor';
import { DocBuilder, type SketchHandle } from '@tweakcad/worker/src/v2/docBuilder';
import { evaluateDocument, type Evaluation } from '@tweakcad/worker/src/v2/evaluate';
import { loadFont, type LoadedFont } from './text';
import { openTestSession, readsClean, rowsOf, type TestSession } from './testKit';
import { loadTestSolver } from './testSetup';

let gcs: GcsWrapper;
let k: OcctKernel;
let font: LoadedFont;
const builds: Evaluation[] = [];
const FONT = new Uint8Array(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../assets/fonts/LilitaOne-Regular.ttf')),
);

beforeAll(async () => {
  gcs = await loadTestSolver();
  k = await OcctKernel.init();
  font = loadFont(FONT, 'Lilita One');
});
afterAll(() => {
  for (const b of builds) b.adapter.dispose();
  k.releaseAll();
});

const DEPTH = 5;
const DISC = Math.PI * 10 * 10 * DEPTH;

function build(doc: Json): Evaluation {
  const ev = evaluateDocument(JSON.parse(JSON.stringify(doc)) as Json, k);
  builds.push(ev);
  return ev;
}

/** The volume of every body the part ends with. */
function volume(ev: Evaluation, part: string): number {
  const state = ev.parts.get(part)?.state;
  const bodies = [...(state?.entities.values() ?? [])].filter((e) => e.kind === 'body');
  return bodies.reduce((sum, b) => sum + (ev.adapter.measures(b.key).volume as number), 0);
}

function open(d: DocBuilder, sketch: SketchHandle): TestSession {
  return openTestSession(gcs, d.document(), d.partId, sketch.feature);
}

function extrude(d: DocBuilder, sketch: SketchHandle, profiles: Json[]): string {
  return d.extrude({ sketch: sketch.feature, profiles, sides: [{ distance: `${DEPTH} mm` }] });
}

describe('a curve across an extruded region', () => {
  it('drawn across a disc and past it on both sides leaves the extrude whole', () => {
    const d = new DocBuilder();
    const sketch = d.sketch('xy', (s) => {
      s.circle(20, 20, 10);
    });
    extrude(d, sketch, [sketch.region([20, 20])]);
    const t = open(d, sketch);
    t.session.setTool('line');
    t.click(5, 22);
    t.click(35, 22);
    t.session.setTool('select');
    expect(rowsOf(t.inputs(), 'regions')).toHaveLength(2);
    const ev = build(t.editor.document);
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, d.partId)).toBeCloseTo(DISC, 3);
  });

  it('deleted, turns an extruded half of the disc into the whole disc', () => {
    const d = new DocBuilder();
    let line = '';
    const sketch = d.sketch('xy', (s) => {
      s.circle(20, 20, 10);
      line = s.line(s.point(5, 22), s.point(35, 22));
    });
    extrude(d, sketch, [sketch.region([20, 25])]);
    const half = volume(build(d.document()), d.partId);
    expect(half).toBeLessThan(DISC / 2);
    const t = open(d, sketch);
    const result = t.session.deleteRows([line]);
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    expect(rowsOf(t.inputs(), 'regions')).toHaveLength(1);
    const ev = build(t.editor.document);
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, d.partId)).toBeCloseTo(DISC, 3);
    expect(readsClean(t.editor)).toBe(true);
  });

  it('removed, gives back the letters a second text placed over an extruded one divided', () => {
    const d = new DocBuilder();
    const lilita = d.font(FONT, 'LilitaOne-Regular.ttf');
    const sketch = d.sketch('xy', (s) => {
      s.text(lilita, 'ANNA', 10, [2, 1]);
    });
    // Every letter's filled region, not the counters inside its holes.
    const curveOf = (loop: SketchHandle['rows'][number]['loop']) => {
      const use = loop[0];
      return JSON.stringify(use && ('closed' in use ? use.closed.curve : use.open.curve));
    };
    const holes = new Set(sketch.rows.flatMap((r) => r.holes.set.map(curveOf)));
    const letters = sketch.rows.filter((r) => !holes.has(curveOf(r.loop)));
    expect(letters).toHaveLength(4);
    extrude(
      d,
      sketch,
      letters.map((r) => sketch.refOf(r.id)),
    );
    const word = volume(build(d.document()), d.partId);
    expect(word).toBeGreaterThan(0);

    const t = open(d, sketch);
    t.session.setTool('text');
    t.session.setTextFont(font);
    t.session.setTextOptions({ string: 'ANNA', size: 10 });
    t.move(0, -1);
    t.click(0, -1);
    expect(t.session.getState().message).toBeNull();
    const texts = rowsOf(t.inputs(), 'text');
    expect(texts).toHaveLength(2);
    const second = texts[1]?.id as string;
    expect(rowsOf(t.inputs(), 'regions').length).toBeGreaterThan(letters.length);
    // The letters still extrude, less the second text's counters that lie wholly inside them: islands no profile
    // holds, so holes in the extrude, as a circle drawn inside a picked region is.
    const over = build(t.editor.document);
    expect(over.pauses).toEqual([]);
    expect(volume(over, d.partId)).toBeLessThan(word);
    expect(volume(over, d.partId)).toBeGreaterThan(word * 0.95);

    const result = t.session.deleteRows([second]);
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    const ev = build(t.editor.document);
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, d.partId)).toBeCloseTo(word, 3);
    expect(readsClean(t.editor)).toBe(true);
  }, 60_000);

  it('keeps the extrude on a text resized from under another text that divided it', () => {
    const oneAt = (size: number) => {
      const d = new DocBuilder();
      const lilita = d.font(FONT, 'LilitaOne-Regular.ttf');
      const sketch = d.sketch('xy', (s) => {
        s.text(lilita, '1', size, [0, 0]);
      });
      expect(sketch.rows).toHaveLength(1);
      extrude(d, sketch, [sketch.refOf(sketch.rows[0]?.id as string)]);
      return { d, sketch };
    };
    const one = oneAt(10);
    const eight = oneAt(8);
    const small = volume(build(eight.d.document()), eight.d.partId);
    const t = open(one.d, one.sketch);
    t.session.setTool('text');
    t.session.setTextFont(font);
    t.session.setTextOptions({ string: 'Text', size: 10 });
    t.move(3.709, 2.364);
    t.click(3.709, 2.364);
    const texts = rowsOf(t.inputs(), 'text');
    expect(texts).toHaveLength(2);
    expect(rowsOf(t.inputs(), 'regions').length).toBeGreaterThan(1);

    // The Text tool picks the "1" and makes it smaller.
    const first = texts[0]?.id as string;
    t.move(1.5, 1);
    t.click(1.5, 1);
    expect(t.session.getState().text.editing).toBe(first);
    t.session.setTextOptions({ size: 8 });
    const resized = t.session.updateText();
    expect(resized.ok, resized.ok ? '' : resized.error.message).toBe(true);
    const ev = build(t.editor.document);
    expect(ev.pauses).toEqual([]);
    expect(volume(ev, one.d.partId)).toBeCloseTo(small, 3);

    t.session.setTool('select');
    const result = t.session.deleteRows([texts[1]?.id as string]);
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    const after = build(t.editor.document);
    expect(after.pauses).toEqual([]);
    expect(volume(after, one.d.partId)).toBeCloseTo(small, 3);
    expect(readsClean(t.editor)).toBe(true);
  }, 60_000);

  it('deleted when it bounds a picked island alone, pauses the extrude of the island', () => {
    const d = new DocBuilder();
    let circle = '';
    const sketch = d.sketch('xy', (s) => {
      s.rect(0, 0, 40, 30);
      circle = s.circle(20, 15, 5);
    });
    const disc = extrude(d, sketch, [sketch.region([20, 15])]);
    const t = open(d, sketch);
    const result = t.session.deleteRows([circle]);
    expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
    const ev = build(t.editor.document);
    expect(ev.pauses.find((p) => p.feature === disc)?.message).toBe(
      'a profile is missing: the sketch region it used is gone',
    );
  });
});
