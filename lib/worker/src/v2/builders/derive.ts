/**
 * `core.derive` (11.1): bodies of another part, an assembly or a library
 * component brought into this part. The source builds as a variant with the
 * derive's insertion overrides; its bodies are placed by `frame`, then, when
 * `mirror` is given, reflected in that default plane of this part. Each
 * derived entity keeps its name in the source with the `derive` step in its
 * `chain` (9.5), and the `mirror` step after it, so a pick on a derived face
 * survives an edit to the source that keeps the face. With `mate`, the
 * source is placed by a frame of its own (a joint origin, or a frame on its
 * geometry) that meets `frame`: origins together, z axes opposed, x along x.
 */
import { resolve, startFeature, type EntityRecord, type ShapeRef } from '@tweakcad/format';
import type { ShapeHandle } from 'occt-wasm';
import { FeaturePause, registerBuilder, type BuildContext, type Json } from '../context';
import { applyToCopies } from '../copies';
import { recordDerive, recordDeriveSource } from '../deriveRecords';
import { STANDARD, frameOf } from '../places';
import { compose, fromFrame, inverse, type Plane, type Rigid } from '../rigid';
import { copyShapes, documentOf, mergeStates, variantOf, type Placeable, type Variant } from '../variants';
import type { Frame, PartResult } from '../context';

/**
 * The source shapes holding the derived bodies. A body that shares its shape
 * with bodies that are not derived comes as a shape of its own, its solid's
 * sub-shapes keeping their keys, so they keep their names.
 */
function picked(ctx: BuildContext, source: Placeable, items: Json): (readonly [ShapeRef, ShapeHandle])[] {
  if ('all' in items) return [...source.shapes];
  const chosen = new Map<ShapeRef, Set<number>>();
  for (const ref of ((items.items as Json).set as Json[]) ?? []) {
    const record = (ref.entity ?? null) as EntityRecord | null;
    if (!record) throw new FeaturePause('only bodies are derived yet');
    const found = resolve(record, source.state, ctx.ev.adapter);
    if (found.outcome !== 'same')
      throw new FeaturePause(`a derived body is ${found.outcome === 'ask' ? 'ambiguous' : 'gone'} in its source`);
    for (const e of found.entities) {
      const shape = e.kind === 'body' ? source.state.bodies.get(e.key) : undefined;
      if (shape === undefined) throw new FeaturePause('only bodies are derived yet');
      chosen.set(shape, (chosen.get(shape) ?? new Set()).add(e.key));
    }
  }
  const { adapter } = ctx.ev;
  return [...chosen].flatMap(([shape, solids]) => {
    if (adapter.topology(shape).solids.length === solids.size)
      return [[shape, source.shapes.get(shape) as ShapeHandle] as const];
    return [...solids].map((solid) => {
      const handle = adapter.handleOf(solid);
      return [adapter.addShape(handle, `derive:${ctx.id}:${solid}`), handle] as const;
    });
  });
}

/**
 * The source's mate frame, in the source's build: a joint origin of the
 * derived part (its frame resolved there), or a frame on the source's
 * geometry whose values are the derive's own.
 */
function mateFrame(ctx: BuildContext, variant: Variant, mate: Json): Frame {
  if (variant.kind !== 'part') throw new FeaturePause('a derive of an assembly is not mated yet');
  const source = variant.result as PartResult;
  if ('origin' in mate) {
    const id = (mate.origin as Json).id;
    const row = ((documentOf(variant.ev).parts as Json[] | undefined) ?? []).find((p) => p.id === variant.id);
    const origin = ((row?.jointOrigins as Json[] | undefined) ?? []).find((o) => o.id === id);
    if (!origin) throw new FeaturePause('the mate names no joint origin of the derived part');
    return frameOf({ ev: variant.ev, part: source }, origin.frame as Json);
  }
  // The frame's supports are the source's geometry; its offset and flip are values of this derive.
  return frameOf({ ev: { ...variant.ev, values: ctx.ev.values }, part: source }, mate.frame as Json);
}

/** The rigid that takes the source's mate frame onto `host`, the two meeting: z opposed, x along x. */
function mated(host: Frame, mate: Frame): Rigid {
  const met: Frame = {
    origin: host.origin,
    x: host.x,
    y: host.y.map((c) => -c) as Frame['y'],
    normal: host.normal.map((c) => -c) as Frame['normal'],
  };
  return compose(fromFrame(met), inverse(fromFrame(mate)));
}

function mirrorPlane(mirror: Json): Plane {
  const ref = mirror.plane as Json;
  const frame = 'standard' in ref ? STANDARD[(ref.standard as Json).name as string] : undefined;
  if (!frame) throw new FeaturePause('a derive mirrors only in a default plane yet');
  return { point: frame.origin, normal: frame.normal };
}

registerBuilder('core.derive', (ctx) => {
  const { ev, part, inputs, id, ordinal } = ctx;
  // The part the derive is written in, whose scope its overrides are read in.
  const owner = ((documentOf(ev).parts as Json[] | undefined) ?? []).find((p) =>
    ((p.timeline as Json[] | undefined) ?? []).some((f) => f.id === id),
  );
  const variant = variantOf(ev, inputs.from as Json, inputs.overrides as Json[], id, (owner?.id as string) ?? '');
  const source = variant.result;
  if (variant.kind === 'part') recordDeriveSource(part, id, source);
  const shapes = picked(ctx, source, inputs.items as Json);
  if (shapes.length === 0) throw new FeaturePause('the source has no body to derive');
  const host = frameOf(ctx, inputs.frame as Json);
  const frame = inputs.mate === undefined ? fromFrame(host) : mated(host, mateFrame(ctx, variant, inputs.mate as Json));
  const mirror = inputs.mirror === undefined ? undefined : mirrorPlane(inputs.mirror as Json);

  const namer = startFeature(mergeStates(part.state, source.state), { feature: id, ordinal }, ev.adapter, ev.names);
  let copies = copyShapes(ev, namer, shapes, { rigid: frame }, { op: { id }, key: { derive: {} } });
  for (const ref of source.shapes.keys()) namer.retire(ref);
  if (mirror) {
    const reflected = copyShapes(
      ev,
      namer,
      copies.map((c) => [c.shape, c.handle] as const),
      { mirror },
      { op: { id }, key: { mirror: {} } },
    );
    for (const c of copies) namer.retire(c.shape);
    copies = reflected;
  }
  applyToCopies(ctx, namer, copies, inputs.operation as Json);
  recordDerive(part, { feature: id, frame, ...(mirror ? { mirror } : {}) });
});
