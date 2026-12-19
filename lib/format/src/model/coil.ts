import { child } from './diagnostics';
import { readOperation, readProfiles } from './extrude';
import { registerFeatureType } from './features';
import type { Json, Reader } from './reader';
import { LENGTH, RATIO, choice, readAxis, value, type InputContext } from './shapes';
import type { Scope, ValueIndex } from './values';

/** The section shapes of `core.coil` (appendix A). */
export const COIL_SECTIONS = ['round', 'square', 'triangleExternal', 'triangleInternal'] as const;

/**
 * `core.coil` (appendix A), typeVersion 1. `advance` holds the pitch, the
 * turns, or both; `height` is given with one of them and absent with both.
 * A section shape is centred on the helix, which `diameter` then sets.
 */
export function readCoilInputs(r: Reader, values: ValueIndex, inputs: Json, path: string, scope: Scope): void {
  const c: InputContext = { r, values, scope };
  const o = r.object(inputs, path, {
    required: ['axis', 'advance', 'section', 'operation'],
    optional: ['diameter', 'height', 'handedness'],
  });
  if (!o) return;
  readAxis(c, o.axis, child(path, 'axis'));
  if (o.diameter !== undefined) value(c, o.diameter, child(path, 'diameter'), LENGTH);
  const advance = r.union(o.advance, child(path, 'advance'), ['pitch', 'turns', 'turnsAndPitch']);
  if (advance) {
    const fields = advance.tag === 'pitch' ? ['p'] : advance.tag === 'turns' ? ['t'] : ['t', 'p'];
    const a = r.object(advance.payload, advance.path, { required: fields });
    if (a && 't' in a) value(c, a.t, child(advance.path, 't'), RATIO);
    if (a && 'p' in a) value(c, a.p, child(advance.path, 'p'), LENGTH);
  }
  const heightPath = child(path, 'height');
  if (advance?.tag === 'turnsAndPitch') {
    if (o.height !== undefined)
      r.diagnostics.refuse('bad-value', heightPath, 'a coil by turns and pitch has no height');
  } else if (o.height !== undefined) value(c, o.height, heightPath, LENGTH);
  else if (advance) r.diagnostics.refuse('missing-field', heightPath, 'missing field "height"');
  if (o.handedness !== undefined) value(c, o.handedness, child(path, 'handedness'), choice('right', 'left'));
  const section = r.union(o.section, child(path, 'section'), ['profiles', 'shape']);
  if (section?.tag === 'profiles') readProfiles(c, section.payload, section.path);
  else if (section) {
    const s = r.object(section.payload, section.path, { required: ['kind', 'size'] });
    if (s) {
      value(c, s.kind, child(section.path, 'kind'), choice(...COIL_SECTIONS));
      value(c, s.size, child(section.path, 'size'), LENGTH);
    }
    if (o.diameter === undefined)
      r.diagnostics.refuse('missing-field', child(path, 'diameter'), 'a coil of a section shape has a diameter');
  }
  readOperation(c, o.operation, child(path, 'operation'));
}

registerFeatureType('core.coil', { versions: [1], readInputs: readCoilInputs });
