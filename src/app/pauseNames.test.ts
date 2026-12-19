import { describe, expect, it } from 'vitest';
import type { Json } from '@tweakcad/editor';
import { Docs } from '@tweakcad/worker/src/v2/assemblyDocs';
import { pausedName } from './pauseNames';

describe('what the console names a pause by', () => {
  it("names an assembly's joint, its joint origins, relation and instance as the browser does, not by their ids", () => {
    const d = new Docs(3);
    const bolt = d.part('Bolt');
    bolt.box('10 mm', '10 mm', '10 mm');
    const nut = d.part('Nut');
    nut.box('13 mm', '13 mm', '7 mm');
    const asm = d.assembly('Assembly 1');
    const boltAt = asm.instance({ part: { id: bolt.id } }, { grounded: true });
    asm.instance({ part: { id: nut.id } });
    const head = asm.origin(d.fixedFrame());
    const top = asm.origin(d.fixedFrame([0, 0, 5]));
    const joint = asm.joint('cylindrical', head, top);
    const screw = asm.relation('screw', [joint], '1.25 mm');
    const doc = d.document({ assembly: { id: asm.id } }) as Json;
    expect(pausedName(doc, joint)).toBe('Cylindrical 1');
    // The joint's `b` is the component it moves, which the Joint panel lists first.
    expect(pausedName(doc, top)).toBe('Cylindrical 1, component 1');
    expect(pausedName(doc, head)).toBe('Cylindrical 1, component 2');
    expect(pausedName(doc, screw)).toBe('Screw 1');
    expect(pausedName(doc, boltAt)).toBe('Bolt:1');
    expect(pausedName(doc, 'feat_gone')).toBe('feat_gone');
  });
});
