/**
 * `core.boolean` and `core.removeBody` (appendix A): live bodies of the part
 * combined or taken out. A boolean adds no roles: faces keep their names, tool
 * faces inside the target included (9.4). With `keepTools` each tool stays,
 * names and all, and the boolean uses up a copy of it made in place, whose
 * names carry the step `{op: this feature, key: {tool: {}}}` (9.5), so the
 * faces it leaves in the target never share a name with the kept tool's.
 */
import { startFeature } from '@tweakcad/format';
import { FLAG, FeaturePause, TEXT, registerBuilder, type BuildContext, type Json } from '../context';
import { copyInPlace, keptToolStep, liveBodies, namedBoolean, namedJoin } from '../operation';
import { entitiesOf } from '../references';

/** True when `ref` names nothing in the part as it stands: a body a feature before no longer makes. */
function gone(ctx: BuildContext, ref: Json): boolean {
  try {
    return entitiesOf(ctx, ref, 'a body').length === 0;
  } catch (e) {
    if (e instanceof FeaturePause && / is gone$/.test(e.message)) return true;
    throw e;
  }
}

registerBuilder('core.boolean', (ctx) => {
  const { inputs, id, ordinal, part } = ctx;
  const { adapter, values, names } = ctx.ev;
  const op = values.literal(inputs.op, TEXT) as 'join' | 'cut' | 'intersect';
  const keep = values.literal(inputs.keepTools, FLAG) === true;

  const namer = startFeature(part.state, { feature: id, ordinal }, adapter, names);
  const toolRefs = (inputs.tools as Json).set as Json[];
  // A tool a feature before no longer makes (a pattern made fewer copies) is named as a tool, with how many.
  const lost = toolRefs.filter((r) => gone(ctx, r)).length;
  if (lost > 0)
    throw new FeaturePause(
      lost === 1
        ? `1 of its ${toolRefs.length} tool bodies is gone; pick it again or remove it`
        : `${lost} of its ${toolRefs.length} tool bodies are gone; pick them again or remove them`,
    );
  if (gone(ctx, inputs.target as Json)) throw new FeaturePause('the target body is gone; pick it again');
  const refs = [inputs.target as Json, ...toolRefs];
  const bodies = liveBodies(ctx, namer, refs, 'a body it combines');
  if (bodies.length !== refs.length) throw new FeaturePause('a body is both the target and a tool');
  const [target, ...kept] = bodies;
  if (!target) throw new FeaturePause('the boolean has no target');
  const tools = keep ? kept.map((tool) => copyInPlace(ctx, namer, tool, keptToolStep(id))) : kept;

  let result = target;
  if (op === 'join') {
    if (tools.length > 0) result = namedJoin(ctx, namer, target, tools);
  } else {
    for (const tool of tools) result = namedBoolean(ctx, namer, op, result, tool, 'tool', undefined, true).live;
  }

  const { solids } = adapter.topology(result.shape);
  if (op === 'join' && solids.length !== 1) throw new FeaturePause('the joined bodies do not touch');
  part.state = namer.finish(solids.map((s) => ({ solid: s.solid, from: { carry: [target.shape] } })));
  for (const body of keep ? [target] : bodies) part.shapes.delete(body.shape);
  if (solids.length > 0) part.shapes.set(result.shape, result.handle);
});

registerBuilder('core.removeBody', (ctx) => {
  const { inputs, id, ordinal, part } = ctx;
  const namer = startFeature(part.state, { feature: id, ordinal }, ctx.ev.adapter, ctx.ev.names);
  for (const body of liveBodies(ctx, namer, (inputs.bodies as Json).set as Json[])) {
    namer.retire(body.shape);
    part.shapes.delete(body.shape);
  }
  part.state = namer.finish([]);
});
