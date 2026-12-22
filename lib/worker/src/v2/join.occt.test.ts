/**
 * `core.boolean`'s join on the real kernel: a converted vase whose twelve
 * fins are combined with its body. One fin lies on the revolve's seam, a few
 * 1e-7 from the body's edges, where a plain fuse loses the body.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { make_gcs_wrapper, type GcsWrapper } from '@salusoft89/planegcs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BooleanOp, OcctKernel, type BooleanOpOptions, type EvolutionData, type ShapeHandle } from 'occt-wasm';
import { saveDocument } from '@tweakcad/editor';
import type { Json } from './context';
import { DocBuilder } from './docBuilder';
import { evaluateDocument } from './evaluate';

const HERE = dirname(fileURLToPath(import.meta.url));
let k: OcctKernel;
let gcs: GcsWrapper;

beforeAll(async () => {
  k = await OcctKernel.init();
  const wasm = [3, 4, 5]
    .map((up) =>
      resolvePath(HERE, '../'.repeat(up), 'node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm'),
    )
    .find((p) => existsSync(p));
  if (!wasm) throw new Error('planegcs.wasm not found');
  gcs = await make_gcs_wrapper(realpathSync(wasm));
}, 60_000);
afterAll(() => k.releaseAll());

describe('joining many bodies', () => {
  it('keeps the body when a tool lies on its seam', { timeout: 120_000 }, () => {
    const text = readFileSync(resolvePath(HERE, '../../../testing/fixtures/vase-combine.cadjson'), 'utf8');
    // Saved as the app saves it, with the tools in canonical order: the order that lost the body.
    const doc = JSON.parse(saveDocument(JSON.parse(text) as never)) as Json;
    const ev = evaluateDocument(doc, k, { solver: gcs });
    try {
      expect(ev.pauses).toEqual([]);
      const [part] = [...ev.parts.values()];
      const bodies = [...(part?.state.entities.values() ?? [])].filter((e) => e.kind === 'body');
      expect(bodies).toHaveLength(1);
      expect(ev.adapter.measures((bodies[0] as { key: number }).key).volume).toBeCloseTo(62696, -1);
    } finally {
      ev.adapter.dispose();
    }
  });
});

describe('the check that a join lost no body', () => {
  /** A 40 × 40 × 10 block, and a 10 × 10 × 10 block at `x` joined onto it. */
  const blocks = (x: number): Json => {
    const d = new DocBuilder();
    const big = d.sketch('xy', (s) => s.rect(0, 0, 40, 40));
    d.extrude({ sketch: big.feature, profiles: [big.region([1, 1])], sides: [{ distance: '10 mm' }] });
    const small = d.sketch('xy', (s) => s.rect(x, 15, 10, 10));
    d.extrude({
      sketch: small.feature,
      profiles: [small.region([x + 1, 16])],
      sides: [{ distance: '10 mm' }],
      op: 'join',
    });
    return d.document();
  };
  /** Evaluates `doc` with the kernel's fuse as `fuse` gives it, counting the volumes measured. */
  const evaluated = (
    doc: Json,
    fuse?: (args: ShapeHandle[], tools: ShapeHandle[], options?: BooleanOpOptions) => EvolutionData,
  ) => {
    const own = { booleanOp: k.booleanOp.bind(k), getVolume: k.getVolume.bind(k) };
    let measured = 0;
    if (fuse)
      k.booleanOp = (op, args, tools, options) =>
        op === BooleanOp.Fuse ? fuse(args, tools, options) : own.booleanOp(op, args, tools, options);
    k.getVolume = (h) => (measured++, own.getVolume(h));
    try {
      const ev = evaluateDocument(doc, k, { solver: gcs });
      ev.adapter.dispose();
      return { pauses: ev.pauses.map((p) => p.message), measured };
    } finally {
      Object.assign(k, own);
    }
  };

  it('measures no volume where every body keeps a face in the union', () => {
    expect(evaluated(blocks(35))).toEqual({ pauses: [], measured: 0 });
  });

  it('measures, and builds, where a body is swallowed whole', () => {
    const { pauses, measured } = evaluated(blocks(15));
    expect(pauses).toEqual([]);
    expect(measured).toBeGreaterThan(0);
  });

  it('pauses where the union leaves a body out', () => {
    // The kernel's result holds the small block alone: the block it was joined onto is lost, its every face gone.
    const lost = evaluated(blocks(15), (args, tools, options) => k.booleanOp(BooleanOp.Common, args, tools, options));
    expect(lost.pauses).toEqual(['the kernel lost a body joining these']);
  });
});

describe('a join whose merged faces leave an invalid solid', () => {
  it('pauses, and fuses only once', () => {
    const d = new DocBuilder();
    const big = d.sketch('xy', (s) => s.rect(0, 0, 40, 40));
    d.extrude({ sketch: big.feature, profiles: [big.region([1, 1])], sides: [{ distance: '10 mm' }] });
    const small = d.sketch('xy', (s) => s.rect(35, 15, 10, 10));
    d.extrude({
      sketch: small.feature,
      profiles: [small.region([36, 16])],
      sides: [{ distance: '10 mm' }],
      op: 'join',
    });
    // The kernel's merged union reads as invalid, as a merge over a sphere's seam once did.
    const own = { booleanOp: k.booleanOp.bind(k), isValid: k.isValid.bind(k) };
    const merged = new Set<ShapeHandle>();
    let fuses = 0;
    k.booleanOp = (op, args, tools, options) => {
      const out = own.booleanOp(op, args, tools, options);
      if (op === BooleanOp.Fuse) fuses++;
      if (options?.simplifyAngularTolerance !== undefined) merged.add(out.result);
      return out;
    };
    k.isValid = (h) => !merged.has(h) && own.isValid(h);
    try {
      const ev = evaluateDocument(d.document(), k, { solver: gcs });
      ev.adapter.dispose();
      expect(ev.pauses.map((p) => p.message)).toEqual(['the kernel built an invalid solid joining these']);
      expect(fuses).toBe(1);
    } finally {
      Object.assign(k, own);
    }
  });
});
