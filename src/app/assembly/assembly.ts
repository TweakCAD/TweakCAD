/**
 * The assembly commands' model (chapter 12): assemblies, instances of parts,
 * assemblies and library components, joint origins and joints, relations,
 * rigid groups and contact sets, positions and exploded views, written as
 * rows of the editor's assembly-row commands; and what the browser shows of
 * them, with labels such as "Bracket:1" and "Revolute 1".
 *
 * The pose solve (12.2) runs in the worker. Its results are written back as
 * the stored placements and joint states in the same undo step as the edit
 * that moved them (see `commit.ts`).
 */
import { GRAMMAR, canonicalRotation, isPlainObject, jointDofs, makeSet, type Quaternion } from '@tweakcad/format';
import type { Doc, Editor, EditorCommand, Json } from '@tweakcad/editor';
import type { AssemblyDisplay, Display, Drive, Placement } from '@tweakcad/worker/src/v2/service/types';
import { emptyPart } from '../document';
import { flagReader, partOf, partsOf } from '../features';
import { literal } from '../modeling/common';
import { componentDesignation } from './designation';

/** Joint kinds (12.1) with their degrees of freedom, in the order the format names them. */
export const JOINT_KINDS = {
  rigid: { label: 'Rigid', dofs: [] },
  revolute: { label: 'Revolute', dofs: ['rz'] },
  slider: { label: 'Slider', dofs: ['tz'] },
  cylindrical: { label: 'Cylindrical', dofs: ['tz', 'rz'] },
  pinSlot: { label: 'Pin-slot', dofs: ['tx', 'rz'] },
  planar: { label: 'Planar', dofs: ['tx', 'ty', 'rz'] },
  ball: { label: 'Ball', dofs: ['rz', 'ry', 'rx'] },
} as const satisfies Record<string, { label: string; dofs: readonly string[] }>;

export type JointKind = keyof typeof JOINT_KINDS;

/** The axis of its joint frame a slider slides along, or a pin-slot's slot runs along (12.1). */
export type SlideAxis = 'x' | 'y' | 'z';

export { jointDofs };

/** A joint row's degrees of freedom: its kind's, a slider's or a pin-slot's along its slide axis; none for an unknown kind. */
export const dofsOf = (joint: Json | undefined): readonly string[] => jointDofs(joint?.kind, joint?.slide) ?? [];

export const RELATION_KINDS = {
  gear: { label: 'Gear', joints: 2, unit: '' },
  rackPinion: { label: 'Rack and pinion', joints: 2, unit: 'mm/deg' },
  screw: { label: 'Screw', joints: 1, unit: 'mm/deg' },
} as const;

export type RelationKind = keyof typeof RELATION_KINDS;

/** The label of a degree of freedom. */
export const DOF_LABELS: Record<string, string> = {
  tx: 'Slide X',
  ty: 'Slide Y',
  tz: 'Slide Z',
  rx: 'Turn X',
  ry: 'Turn Y',
  rz: 'Turn Z',
};

export const isTranslation = (dof: string) => dof.startsWith('t');

export const IDENTITY_PLACEMENT: Placement = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };

export function assembliesOf(doc: Doc): Json[] {
  return Array.isArray(doc.assemblies) ? (doc.assemblies as Json[]) : [];
}

export function assemblyOf(doc: Doc, id: string): Json | undefined {
  return assembliesOf(doc).find((a) => a.id === id);
}

export function libraryOf(doc: Doc): Json[] {
  return Array.isArray(doc.library) ? (doc.library as Json[]) : [];
}

export function rowsOf(assembly: Json | undefined, table: string): Json[] {
  return assembly && Array.isArray(assembly[table]) ? (assembly[table] as Json[]) : [];
}

/** The library entry a `library` value names directly (`{"library": {"id"}}` in its refs, the whole expression). */
export function libraryEntryOf(doc: Doc, value: unknown): Json | undefined {
  if (!isPlainObject(value) || !isPlainObject(value.def) || !isPlainObject(value.def.expr)) return undefined;
  const expr = value.def.expr;
  const refs = isPlainObject(expr.refs) ? expr.refs : {};
  const ref = refs[String(expr.text).trim()];
  const id = isPlainObject(ref) && isPlainObject(ref.library) ? ref.library.id : undefined;
  return libraryOf(doc).find((e) => e.id === id);
}

/** The name of what an instance places, or a derive brings in: a part, an assembly or a library component. */
export function definitionName(doc: Doc, of: unknown): string {
  if (!isPlainObject(of)) return 'Instance';
  if (isPlainObject(of.part)) return String(partOf(doc, String(of.part.id))?.name ?? 'Part');
  if (isPlainObject(of.assembly)) return String(assemblyOf(doc, String(of.assembly.id))?.name ?? 'Assembly');
  if (isPlainObject(of.component)) return String(libraryEntryOf(doc, of.component.value)?.name ?? 'Component');
  return 'Instance';
}

/** What an insertion of `of` with `overrides` is called: a component's designation (16.4), or else the name of what it places. */
export function insertionName(doc: Doc, of: unknown, overrides: readonly Json[]): string {
  if (isPlainObject(of) && isPlainObject(of.component)) {
    const definition = (
      (libraryEntryOf(doc, of.component.value)?.content as Json | undefined)?.inline as Json | undefined
    )?.definition;
    const designation = isPlainObject(definition) ? componentDesignation(doc, definition as Doc, overrides) : null;
    if (designation) return designation;
  }
  return definitionName(doc, of);
}

const sameOf = (a: unknown, b: unknown) => JSON.stringify(definitionKey(a)) === JSON.stringify(definitionKey(b));

function definitionKey(of: unknown): unknown {
  if (!isPlainObject(of)) return null;
  if (isPlainObject(of.part)) return { part: of.part.id };
  if (isPlainObject(of.assembly)) return { assembly: of.assembly.id };
  if (isPlainObject(of.component) && isPlainObject(of.component.value)) {
    const def = of.component.value.def as Json | undefined;
    return { component: (def?.expr as Json | undefined)?.refs ?? null };
  }
  return null;
}

/** "Bracket:2": the definition's name and the instance's number among the assembly's instances of it. */
export function instanceLabel(doc: Doc, assembly: Json, instance: string): string {
  const rows = rowsOf(assembly, 'instances');
  const row = rows.find((r) => r.id === instance);
  if (!row) return 'Instance';
  // Numbered among the instances that share its name: two sizes of one component count apart.
  const nameOf = (r: Json) => insertionName(doc, r.of, Array.isArray(r.overrides) ? (r.overrides as Json[]) : []);
  const name = nameOf(row);
  const same = rows.filter((r) => sameOf(r.of, row.of) && nameOf(r) === name);
  return `${name}:${same.indexOf(row) + 1}`;
}

/** An instance a placed assembly holds, as that assembly names it, with what it places in turn. */
export interface SubInstance {
  id: string;
  label: string;
  children: SubInstance[];
}

/**
 * The instances of the assembly `of` places, a local assembly or a library
 * component whose root is one, each named as that assembly names it and with
 * its own instances under it; none for a part. Read in the document that
 * holds the assembly, so a component's rows name its own parts.
 */
export function subInstances(doc: Doc, of: unknown, depth = 0): SubInstance[] {
  if (depth > 8 || !isPlainObject(of)) return [];
  let holder: Doc = doc;
  let assembly: Json | undefined;
  if (isPlainObject(of.assembly)) assembly = assemblyOf(doc, String(of.assembly.id));
  else if (isPlainObject(of.component)) {
    const definition = (
      (libraryEntryOf(doc, of.component.value)?.content as Json | undefined)?.inline as Json | undefined
    )?.definition;
    const root = isPlainObject(definition) && isPlainObject(definition.root) ? definition.root.assembly : undefined;
    if (!isPlainObject(definition) || !isPlainObject(root)) return [];
    holder = definition as Doc;
    assembly = assemblyOf(holder, String(root.id));
  }
  if (!assembly) return [];
  const row = assembly;
  return rowsOf(row, 'instances').map((r) => ({
    id: String(r.id),
    label: instanceLabel(holder, row, String(r.id)),
    children: subInstances(holder, r.of, depth + 1),
  }));
}

/** A joint's name; without one, "Revolute 2": the joint kind and the joint's number among the assembly's joints of that kind. */
export function jointLabel(assembly: Json, joint: string): string {
  const rows = rowsOf(assembly, 'joints');
  const row = rows.find((r) => r.id === joint);
  if (!row) return 'Joint';
  if (typeof row.name === 'string' && row.name.trim() !== '') return row.name;
  const kind = JOINT_KINDS[row.kind as JointKind]?.label ?? String(row.kind);
  return `${kind} ${rows.filter((r) => r.kind === row.kind).indexOf(row) + 1}`;
}

/** Renames a joint; an empty name gives it its numbered label again. */
export function renameJointCommand(joint: string, name: string): EditorCommand {
  const text = name.trim();
  return text === ''
    ? { type: 'editAssemblyRow', row: joint, unset: ['name'] }
    : { type: 'editAssemblyRow', row: joint, set: { name: text } };
}

/** Whether an attribute targets `joint` (16.1). */
const targetsJoint = (attribute: Json, joint: string) => {
  const target = attribute.target as Json | undefined;
  return isPlainObject(target?.object) && isPlainObject(target.object.joint) && target.object.joint.id === joint;
};

/** The assembly's attribute on `joint`, if any. */
export function jointAttribute(assembly: Json | undefined, joint: string): Json | undefined {
  const attributes = Array.isArray(assembly?.attributes) ? (assembly.attributes as Json[]) : [];
  return attributes.find((a) => targetsJoint(a, joint));
}

/** Whether a joint is locked (16.1): it holds where it stands, and neither Drive nor a drag moves it. */
export function jointLocked(doc: Doc, assembly: Json | undefined, joint: string): boolean {
  const lock = (jointAttribute(assembly, joint)?.properties as Json | undefined)?.locked;
  return lock !== undefined && flagReader(doc)(lock);
}

/**
 * Locks or unlocks a joint, as an attribute of its assembly: locking sets
 * `locked` on the joint's attribute, or adds one; unlocking clears it, and
 * removes the attribute when it sets nothing else.
 */
export function jointLockCommands(editor: Editor, assembly: Json, joint: string, on: boolean): EditorCommand[] {
  const existing = jointAttribute(assembly, joint);
  const props = (existing?.properties as Json | undefined) ?? {};
  if (on) {
    if (existing)
      return [{ type: 'editAttribute', attribute: String(existing.id), set: { locked: literal(editor, 'true') } }];
    const attribute = {
      id: editor.newId('attr'),
      target: { object: { joint: { id: joint } } },
      properties: { locked: literal(editor, 'true') },
    };
    return [{ type: 'addAttribute', owner: String(assembly.id), attribute }];
  }
  if (!existing || !('locked' in props)) return [];
  if (Object.keys(props).length === 1) return [{ type: 'removeAttribute', attribute: String(existing.id) }];
  return [{ type: 'editAttribute', attribute: String(existing.id), unset: ['locked'] }];
}

export function relationLabel(assembly: Json, relation: string): string {
  const rows = rowsOf(assembly, 'relations');
  const row = rows.find((r) => r.id === relation);
  if (!row) return 'Relation';
  const kind = RELATION_KINDS[row.kind as RelationKind]?.label ?? String(row.kind);
  return `${kind} ${rows.filter((r) => r.kind === row.kind).indexOf(row) + 1}`;
}

/** The next free "Base n" among names already taken. */
export function nextName(taken: readonly unknown[], base: string): string {
  const used = new Set(taken.map(String));
  let n = 1;
  while (used.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** A placement as the format stores it (2.7): a unit quaternion in its canonical sign. */
export function storedPlacement(p: Placement): Placement {
  const [x, y, z, w] = p.rotation;
  const n = Math.hypot(x, y, z, w) || 1;
  const rotation = canonicalRotation([x / n, y / n, z / n, w / n] as Quaternion) as Placement['rotation'];
  return {
    position: [p.position[0] + 0, p.position[1] + 0, p.position[2] + 0],
    rotation: rotation.map((c) => c + 0) as Placement['rotation'],
  };
}

/** A path of one instance (9.1). */
export const pathOf = (instance: string): Json => ({ path: [{ instance: { id: instance } }] });

/** The instance id a top-level path names, or null for a nested one or a copy. */
/** The steps of an instance path. */
export const stepsOf = (path: unknown): unknown[] =>
  isPlainObject(path) && Array.isArray(path.path) ? (path.path as unknown[]) : [];

/**
 * The instance a joint end stands on (a fixed frame's instance, or by the chain of its references' names), or null
 * for the assembly's ground.
 */
export function endInstance(doc: Json, assembly: string, end: unknown, instances: readonly string[]): string | null {
  const row = assemblyOf(doc, assembly);
  let frame: unknown = end;
  if (isPlainObject(end) && isPlainObject(end.origin))
    frame = rowsOf(row, 'jointOrigins').find((o) => o.id === (end.origin as Json).id)?.frame;
  else if (isPlainObject(end) && isPlainObject(end.frame)) frame = end.frame;
  if (isPlainObject(frame) && isPlainObject(frame.fixed) && frame.fixed.instance !== undefined) {
    const first = stepsOf(frame.fixed.instance)[0];
    const id = isPlainObject(first) && isPlainObject(first.instance) ? first.instance.id : undefined;
    return instances.find((i) => i === id) ?? null;
  }
  const names = isPlainObject(doc.names) ? doc.names : {};
  const hashes: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isPlainObject(v)) {
      if (isPlainObject(v.entity) && Array.isArray(v.entity.id)) hashes.push(...(v.entity.id as string[]));
      else Object.values(v).forEach(walk);
    }
  };
  walk(frame);
  return instances.find((i) => hashes.some((h) => mentionsInstance((names[h] as Json | undefined)?.chain, i))) ?? null;
}

/**
 * Why a joint between two ends (their instances; null for the assembly's
 * own geometry) cannot move at all (12.2): both are held fast, to the
 * ground (a grounded instance, the assembly's own geometry) or to each
 * other, through rigid groups and joints that do not move (a rigid joint, a
 * locked one) other than `except`. Says what holds each end that is an
 * instance; null where the joint can move.
 */
export function heldFast(
  doc: Doc,
  assembly: string,
  ends: readonly [string | null, string | null],
  except?: string,
): string | null {
  const asm = assemblyOf(doc, assembly);
  if (!asm) return null;
  const flag = flagReader(doc);
  const rows = rowsOf(asm, 'instances').filter((r) => !flag(r.suppressed));
  const ids = rows.map((r) => r.id as string);
  const GROUND = '';
  // Each tie, both ways, with what makes it: a group or joint's label, or null for a grounded instance.
  const ties = new Map<string, { to: string; by: string | null }[]>();
  const tie = (x: string, y: string, by: string | null) => {
    ties.set(x, [...(ties.get(x) ?? []), { to: y, by }]);
    ties.set(y, [...(ties.get(y) ?? []), { to: x, by }]);
  };
  for (const r of rows) if (flag(r.grounded)) tie(r.id as string, GROUND, null);
  rowsOf(asm, 'rigidGroups').forEach((g, i) => {
    const members = (((g.members as Json | undefined)?.set as Json[] | undefined) ?? []).flatMap((m) => {
      const id = instanceOfPath(m);
      return id && ids.includes(id) ? [id] : [];
    });
    for (const m of members.slice(1)) tie(members[0] as string, m, `Rigid Group ${i + 1}`);
  });
  for (const j of rowsOf(asm, 'joints')) {
    const id = j.id as string;
    if (id === except || flag(j.suppressed)) continue;
    if (jointDofs(j.kind, j.slide)?.length !== 0 && !jointLocked(doc, asm, id)) continue;
    const a = endInstance(doc, assembly, j.a, ids) ?? GROUND;
    const b = endInstance(doc, assembly, j.b, ids) ?? GROUND;
    if (a !== b) tie(a, b, jointLabel(asm, id));
  }
  // The first tie on a shortest way from one node to another; undefined where none leads there.
  const way = (from: string, to: string): { by: string | null } | undefined => {
    const first = new Map<string, { by: string | null }>();
    const queue = [from];
    const seen = new Set(queue);
    while (queue.length > 0) {
      const at = queue.shift() as string;
      for (const t of ties.get(at) ?? []) {
        if (seen.has(t.to)) continue;
        seen.add(t.to);
        first.set(t.to, at === from ? { by: t.by } : (first.get(at) as { by: string | null }));
        if (t.to === to) return first.get(t.to);
        queue.push(t.to);
      }
    }
    return undefined;
  };
  const [a, b] = ends.map((e) => e ?? GROUND) as [string, string];
  if (a === b) return null;
  const name = (i: string) => instanceLabel(doc, asm, i);
  const held = [a, b].filter((e) => e !== GROUND).map((e) => ({ e, way: way(e, GROUND) }));
  if (held.every((h) => h.way)) {
    if (held.every((h) => h.way?.by === null))
      return held.length === 2
        ? `${name(a)} and ${name(b)} are both grounded`
        : `${held.map((h) => name(h.e)).join('')} is grounded`;
    return held
      .map((h) => (h.way?.by === null ? `${name(h.e)} is grounded` : `${name(h.e)} is held fast by ${h.way?.by}`))
      .join(' and ');
  }
  const together = a !== GROUND && b !== GROUND ? way(a, b) : undefined;
  return together ? `${name(a)} and ${name(b)} are held together by ${together.by}` : null;
}

export function instanceOfPath(path: unknown): string | null {
  const steps = isPlainObject(path) && Array.isArray(path.path) ? (path.path as Json[]) : [];
  const only = steps.length === 1 ? steps[0] : undefined;
  return isPlainObject(only) && isPlainObject(only.instance) && typeof only.instance.id === 'string'
    ? only.instance.id
    : null;
}

// ---- rows ----

/** An empty assembly row (12.1). */
export function assemblyRow(editor: Editor, name: string): Json {
  return {
    id: editor.newId('asm'),
    name,
    parameters: [],
    configurations: [],
    instances: [],
    jointOrigins: [],
    joints: [],
    relations: [],
    rigidGroups: [],
    contactSets: [],
    timeline: [],
    positions: [],
    activePosition: { current: {} },
    explodedViews: [],
    attributes: [],
    notes: [],
    properties: {},
    solver: 1,
  };
}

export interface InstanceOptions {
  placement?: Placement;
  grounded?: boolean;
  overrides?: Json[];
}

/** An instance row of `of` (a part, an assembly or a library component). */
export function instanceRow(editor: Editor, of: Json, o: InstanceOptions = {}): Json {
  return {
    id: editor.newId('inst'),
    of,
    placement: storedPlacement(o.placement ?? IDENTITY_PLACEMENT),
    grounded: literal(editor, o.grounded ? 'true' : 'false'),
    suppressed: literal(editor, 'false'),
    overrides: o.overrides ?? [],
  };
}

/** A value object of a library entry, as an instance's `of.component.value` or a derive's `from.component.value`. */
export function libraryValue(editor: Editor, entry: string): Json {
  return {
    id: editor.newId('val'),
    def: { expr: { text: 'component', grammar: GRAMMAR, refs: { component: { library: { id: entry } } } } },
  };
}

/** The commands that make a new assembly holding `parts` (the first grounded), as the document's root. */
export function newAssemblyCommands(
  editor: Editor,
  name: string,
  parts: readonly string[],
): { commands: EditorCommand[]; assembly: string } {
  const row = assemblyRow(editor, name);
  parts.forEach((part, i) =>
    (row.instances as Json[]).push(instanceRow(editor, { part: { id: part } }, { grounded: i === 0 })),
  );
  return {
    assembly: row.id as string,
    commands: [
      { type: 'addAssembly', assembly: row },
      { type: 'setRoot', root: { assembly: { id: row.id } } },
    ],
  };
}

/** The commands that add an empty part and an instance of it to `assembly`. */
export function newPartCommands(
  editor: Editor,
  assembly: string,
  name: string,
): { commands: EditorCommand[]; part: string; instance: string } {
  const part = editor.newId('part');
  const instance = instanceRow(editor, { part: { id: part } });
  return {
    part,
    instance: instance.id as string,
    commands: [
      { type: 'addPart', part: emptyPart(part, name) },
      { type: 'addAssemblyRow', assembly, table: 'instances', row: instance },
    ],
  };
}

/** A part name not taken yet: "Part n". */
export function nextPartName(doc: Doc): string {
  return nextName(
    partsOf(doc).map((p) => p.name),
    'Part',
  );
}

/** Whether an attached frame or joint end mentions instance `instance` anywhere in its references. */
export function mentionsInstance(value: unknown, instance: string): boolean {
  if (Array.isArray(value)) return value.some((v) => mentionsInstance(v, instance));
  if (!isPlainObject(value)) return false;
  if (isPlainObject(value.instance) && value.instance.id === instance) return true;
  return Object.values(value).some((v) => mentionsInstance(v, instance));
}

/**
 * Whether a frame stands on `instance`: a fixed frame in its coordinates, or a reference record whose names chain
 * through it (the `chain` in its name table entries says so).
 */
function recordThrough(doc: Doc, value: unknown, instance: string): boolean {
  const names = isPlainObject(doc.names) ? doc.names : {};
  const hashes: string[] = [];
  let placedIn = false;
  const walk = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (isPlainObject(v)) {
      if (isPlainObject(v.entity) && Array.isArray(v.entity.id)) hashes.push(...(v.entity.id as string[]));
      else if (isPlainObject(v.fixed) && v.fixed.instance !== undefined)
        placedIn ||= mentionsInstance(v.fixed.instance, instance);
      else Object.values(v).forEach(walk);
    }
  };
  walk(value);
  return placedIn || hashes.some((h) => mentionsInstance((names[h] as Json | undefined)?.chain, instance));
}

/**
 * Removing an instance removes what stands on it: joint origins attached to
 * its geometry, joints that use those origins or frames on it, relations of
 * those joints, and its membership of groups, contact sets and
 * exploded-view steps.
 */
export function removeInstanceCommands(doc: Doc, assembly: Json, instance: string): EditorCommand[] {
  const commands: EditorCommand[] = [];
  const origins = rowsOf(assembly, 'jointOrigins')
    .filter((o) => recordThrough(doc, o.frame, instance))
    .map((o) => o.id as string);
  const joints = rowsOf(assembly, 'joints')
    .filter((j) =>
      [j.a, j.b].some((end) =>
        isPlainObject(end) && isPlainObject(end.origin)
          ? origins.includes(String(end.origin.id))
          : recordThrough(doc, end, instance),
      ),
    )
    .map((j) => j.id as string);
  commands.push(...removeJointsCommands(assembly, joints, origins));
  for (const table of ['rigidGroups', 'contactSets'] as const) {
    for (const g of rowsOf(assembly, table)) {
      const members = (((g.members as Json | undefined)?.set as Json[] | undefined) ?? []).filter(
        (m) => !mentionsInstance(m, instance),
      );
      const before = ((g.members as Json | undefined)?.set as Json[] | undefined)?.length ?? 0;
      if (members.length === before) continue;
      commands.push(
        members.length < 2
          ? { type: 'removeAssemblyRow', row: g.id as string }
          : { type: 'editAssemblyRow', row: g.id as string, set: { members: makeSet(members) as unknown as Json } },
      );
    }
  }
  for (const e of rowsOf(assembly, 'explodedViews')) {
    const steps = (Array.isArray(e.steps) ? (e.steps as Json[]) : [])
      .map((s) => ({
        ...s,
        instances: makeSet(
          (((s.instances as Json).set as Json[]) ?? []).filter((m) => !mentionsInstance(m, instance)),
        ) as unknown as Json,
      }))
      .filter((s) => ((s.instances as Json).set as Json[]).length > 0);
    if (JSON.stringify(steps) !== JSON.stringify(e.steps))
      commands.push({ type: 'editAssemblyRow', row: e.id as string, set: { steps } });
  }
  commands.push({ type: 'removeAssemblyRow', row: instance });
  return commands;
}

/**
 * Removing joints removes the relations between them, their attributes (a lock),
 * and the joint origins no remaining joint uses (with `origins`, those too).
 */
export function removeJointsCommands(
  assembly: Json,
  joints: readonly string[],
  origins: readonly string[] = [],
): EditorCommand[] {
  const commands: EditorCommand[] = [];
  for (const r of rowsOf(assembly, 'relations')) {
    if (Array.isArray(r.joints) && (r.joints as string[]).some((j) => joints.includes(j)))
      commands.push({ type: 'removeAssemblyRow', row: r.id as string });
  }
  for (const j of joints) {
    const attribute = jointAttribute(assembly, j);
    if (attribute) commands.push({ type: 'removeAttribute', attribute: String(attribute.id) });
    commands.push({ type: 'removeAssemblyRow', row: j });
  }
  const originOf = (end: unknown) => (isPlainObject(end) && isPlainObject(end.origin) ? String(end.origin.id) : null);
  const kept = new Set(
    rowsOf(assembly, 'joints')
      .filter((j) => !joints.includes(j.id as string))
      .flatMap((j) => [originOf(j.a), originOf(j.b)]),
  );
  const used = new Set(
    rowsOf(assembly, 'joints')
      .filter((j) => joints.includes(j.id as string))
      .flatMap((j) => [originOf(j.a), originOf(j.b)]),
  );
  for (const o of rowsOf(assembly, 'jointOrigins')) {
    const id = o.id as string;
    if (origins.includes(id) || (used.has(id) && !kept.has(id))) commands.push({ type: 'removeAssemblyRow', row: id });
  }
  return commands;
}

/** A joint origin row on an attached frame. */
export function jointOriginRow(editor: Editor, frame: Json): Json {
  return { id: editor.newId('jor'), frame };
}

export interface JointOptions {
  /** Limits per degree of freedom, as value texts (mm, deg); absent: free. */
  limits?: Record<string, { min: Json; max: Json }>;
  state?: Record<string, number>;
  /** A slider's slide axis, when not z. */
  slide?: SlideAxis | undefined;
}

/** A joint row between two joint origins. */
export function jointRow(editor: Editor, kind: JointKind, a: string, b: string, o: JointOptions = {}): Json {
  const limits: Json = {};
  for (const [dof, range] of Object.entries(o.limits ?? {}))
    limits[dof] = { between: { min: range.min, max: range.max } };
  return {
    id: editor.newId('jnt'),
    kind,
    a: { origin: { id: a } },
    b: { origin: { id: b } },
    limits,
    rest: {},
    state: o.state ?? {},
    suppressed: literal(editor, 'false'),
    ...(o.slide && o.slide !== 'z' ? { slide: o.slide } : {}),
  };
}

/** A relation row between joints. */
export function relationRow(editor: Editor, kind: RelationKind, joints: readonly string[], ratio: Json): Json {
  return { id: editor.newId('rel'), kind, joints: [...joints], ratio };
}

/** A rigid group or contact set of instances. */
export function memberRow(editor: Editor, table: 'rigidGroups' | 'contactSets', instances: readonly string[]): Json {
  return { id: editor.newId(table === 'rigidGroups' ? 'grp' : 'set'), members: makeSet(instances.map(pathOf)) };
}

/** A position holding every joint's current values, from the shown solve. */
export function positionRow(editor: Editor, name: string, solved: AssemblyDisplay | undefined): Json {
  const state: Json = {};
  for (const [joint, values] of Object.entries(solved?.joints ?? {}))
    if (Object.keys(values).length > 0) state[joint] = { ...values };
  return { id: editor.newId('pos'), name, state };
}

/** An exploded view: each step moves its instances by a translation. */
export function explodedRow(
  editor: Editor,
  name: string,
  steps: readonly { instances: readonly string[]; move: Json }[],
): Json {
  return {
    id: editor.newId('exp'),
    name,
    steps: steps.map((s) => ({ instances: makeSet(s.instances.map(pathOf)), transform: s.move })),
  };
}

/** The stored joint state that differs from the solved one by more than this does not stay as it is. */
const SOLVED_TOLERANCE = 1e-7;

function differs(a: readonly number[], b: readonly number[]): boolean {
  return a.some((v, i) => Math.abs(v - (b[i] ?? NaN)) > SOLVED_TOLERANCE || Number.isNaN(b[i] ?? NaN));
}

/** A joint value as a field shows it: mm, or degrees. */
const amount = (dof: string, v: number) => {
  const n = Math.round(v * 100) / 100 + 0;
  return isTranslation(dof) ? `${n} mm` : `${n}°`;
};

/**
 * How a drive (Drive Joint) came out in `display`, `doc` holding the
 * driven joint's typed state: a refusal when the joints it moves cannot
 * all hold there (nothing is written then), or a note for each degree of
 * freedom a limit stopped short, its own or a linked joint's, or that
 * stopped before the loop would jump onto another branch; none where the
 * value reached reads as the one typed.
 */
export function driveOutcome(
  doc: Doc,
  display: Display,
  drive: { assembly: string; joint: string; dofs?: string[] | undefined },
): { refusal: string | null; note: string | null } {
  const asm = assemblyOf(doc, drive.assembly);
  const shown = display.assemblies.find((a) => a.id === drive.assembly);
  const outcome = shown?.drive;
  if (!asm || !outcome || outcome.joint !== drive.joint) return { refusal: null, note: null };
  const label = jointLabel(asm, drive.joint);
  const row = rowsOf(asm, 'joints').find((j) => j.id === drive.joint);
  // The values the drive holds, those it names: the others were the loop's to move.
  const typed = Object.entries((row?.state as Record<string, number> | undefined) ?? {}).filter(
    ([dof]) => !drive.dofs || drive.dofs.includes(dof),
  );
  const at = typed.map(([dof, v]) => amount(dof, v)).join(', ');
  // A joint whose two sides are held fast moves nowhere: that is the reason, before any limit or loop. Its ends are
  // named as the Joint panel lists them, the moving end `b` first.
  const instances = rowsOf(asm, 'instances').map((r) => r.id as string);
  const fast =
    row && (!outcome.closed || outcome.stops.length > 0)
      ? heldFast(
          doc,
          drive.assembly,
          [endInstance(doc, drive.assembly, row.b, instances), endInstance(doc, drive.assembly, row.a, instances)],
          drive.joint,
        )
      : null;
  if (fast) return { refusal: `${label} cannot reach ${at}: ${fast}`, note: null };
  if (!outcome.closed) {
    // A motion link of the joint that does not hold is the reason, named; otherwise the loop's joints are.
    const link = rowsOf(asm, 'relations').find(
      (r) => (r.joints as string[]).includes(drive.joint) && display.pauses.some((p) => p.feature === r.id),
    );
    const why = !link
      ? 'the joints it moves cannot all hold there'
      : link.kind === 'screw'
        ? `${relationLabel(asm, link.id as string)} ties its slide to its turn another way`
        : `${relationLabel(asm, link.id as string)} cannot hold there`;
    return { refusal: `${label} cannot reach ${at}: ${why}`, note: null };
  }
  const solved = shown.joints[drive.joint] ?? {};
  const asTyped = new Map(typed);
  // A stop where the value reached reads as the one typed says nothing: the drive got there, as far as it shows.
  const notes = outcome.stops.flatMap(({ dof, by }) => {
    const reached = amount(dof, solved[dof] ?? 0);
    if (asTyped.has(dof) && reached === amount(dof, asTyped.get(dof) as number)) return [];
    const stop = `${label} stops at ${reached}`;
    if (by === undefined) return [`${stop}, where the joints it moves cannot follow on`];
    return [by === drive.joint ? `${stop}, its limit` : `${stop}, where ${jointLabel(asm, by)} reaches its limit`];
  });
  return { refusal: null, note: notes.length > 0 ? notes.join('; ') : null };
}

/**
 * The edits that write a solve back (12.2): each top-level instance's
 * placement and each joint's state, where they differ from what is stored.
 * Copies, and instances inside nested assemblies, are their own rows'
 * business and are left as they are.
 *
 * A drive marks its joint `driven`, so later solves hold it, and takes the
 * mark off every other joint whose values it changes; a drive made while a
 * position is active makes the pose the current one again, so the
 * position does not take the drive back. Outside a
 * drive, a driven joint keeps its `state`: where the loop could not close
 * around it, the value it was driven to stays the one the next solve holds;
 * but a chosen position sets every joint, driven ones too, and they keep
 * their mark, held at the position's values.
 */
export function solvedCommands(doc: Doc, display: Display, drive?: Drive): EditorCommand[] {
  const out: EditorCommand[] = [];
  for (const shown of display.assemblies) {
    const row = assemblyOf(doc, shown.id);
    if (!row) continue;
    const instances = new Map(rowsOf(row, 'instances').map((r) => [r.id as string, r]));
    const done = new Set<string>();
    for (const inst of shown.instances) {
      const steps = isPlainObject(inst.path) && Array.isArray(inst.path.path) ? (inst.path.path as Json[]) : [];
      const first = steps[0];
      const id = isPlainObject(first) && isPlainObject(first.instance) ? String(first.instance.id) : null;
      // A leaf of a nested assembly carries the placement of its own part, not of the instance row.
      if (!id || steps.length !== 1 || done.has(id)) continue;
      done.add(id);
      const stored = instances.get(id)?.placement as Placement | undefined;
      const solved = storedPlacement(inst.placement);
      if (!stored || differs([...stored.position, ...stored.rotation], [...solved.position, ...solved.rotation])) {
        out.push({ type: 'editAssemblyRow', row: id, set: { placement: solved as unknown as Json } });
      }
    }
    const driving = drive?.assembly === shown.id;
    // A chosen position sets every joint, driven ones too; a drive moves the pose off it, back to the current one.
    const positioned = isPlainObject(row.activePosition) && isPlainObject(row.activePosition.position);
    if (driving && positioned) out.push({ type: 'setActivePosition', assembly: shown.id });
    for (const joint of rowsOf(row, 'joints')) {
      const id = joint.id as string;
      const values = shown.joints[id];
      const marked = joint.driven === true;
      if (driving && drive?.joint === id && !marked)
        out.push({ type: 'editAssemblyRow', row: id, set: { driven: true } });
      if (!values || Object.keys(values).length === 0) continue;
      const state = isPlainObject(joint.state) ? (joint.state as Record<string, number>) : {};
      const dofs = Object.keys(values);
      const moved =
        dofs.some((d) => typeof state[d] !== 'number') ||
        differs(
          dofs.map((d) => state[d] as number),
          dofs.map((d) => values[d] as number),
        );
      if (!moved || (marked && !driving && !positioned)) continue;
      out.push({
        type: 'editAssemblyRow',
        row: id,
        set: { state: Object.fromEntries(dofs.map((d) => [d, (values[d] as number) + 0])) },
        ...(marked && driving && drive?.joint !== id ? { unset: ['driven'] } : {}),
      });
    }
  }
  return out;
}

/** What the browser shows of an assembly. */
export interface AssemblyView {
  id: string;
  name: string;
  isRoot: boolean;
  instances: {
    id: string;
    label: string;
    grounded: boolean;
    suppressed: boolean;
    status: 'success' | 'failed';
    message?: string;
    of: Json;
    part: string | null;
  }[];
  joints: {
    id: string;
    label: string;
    kind: string;
    suppressed: boolean;
    locked: boolean;
    status: 'success' | 'failed';
    message?: string;
    values: Record<string, number>;
  }[];
  relations: { id: string; label: string; status: 'success' | 'failed'; message?: string }[];
  rigidGroups: { id: string; label: string; members: string[] }[];
  contactSets: { id: string; label: string; members: string[] }[];
  positions: { id: string; name: string }[];
  activePosition: string | null;
  explodedViews: { id: string; name: string }[];
}

export function assemblyView(doc: Doc, id: string, display: Display | null): AssemblyView | null {
  const row = assemblyOf(doc, id);
  if (!row) return null;
  const paused = new Map((display?.pauses ?? []).map((p) => [p.feature, p.message]));
  const shown = display?.assemblies.find((a) => a.id === id);
  const status = (row: string) =>
    paused.has(row)
      ? { status: 'failed' as const, message: paused.get(row) as string }
      : { status: 'success' as const };
  const root = isPlainObject(doc.root) && isPlainObject(doc.root.assembly) ? doc.root.assembly.id : null;
  const flag = flagReader(doc);
  const membersOf = (g: Json) =>
    (((g.members as Json | undefined)?.set as Json[] | undefined) ?? []).flatMap((m) => {
      const inst = instanceOfPath(m);
      return inst ? [instanceLabel(doc, row, inst)] : [];
    });
  return {
    id,
    name: String(row.name ?? 'Assembly'),
    isRoot: root === id,
    instances: rowsOf(row, 'instances').map((r) => ({
      id: r.id as string,
      label: instanceLabel(doc, row, r.id as string),
      grounded: flag(r.grounded),
      suppressed: flag(r.suppressed),
      of: r.of as Json,
      part: isPlainObject(r.of) && isPlainObject((r.of as Json).part) ? String(((r.of as Json).part as Json).id) : null,
      ...status(r.id as string),
    })),
    joints: rowsOf(row, 'joints').map((j) => ({
      id: j.id as string,
      label: jointLabel(row, j.id as string),
      kind: String(j.kind),
      suppressed: flag(j.suppressed),
      locked: jointLocked(doc, row, j.id as string),
      values: shown?.joints[j.id as string] ?? {},
      ...status(j.id as string),
    })),
    relations: rowsOf(row, 'relations').map((r) => ({
      id: r.id as string,
      label: relationLabel(row, r.id as string),
      ...status(r.id as string),
    })),
    rigidGroups: rowsOf(row, 'rigidGroups').map((g, i) => ({
      id: g.id as string,
      label: `Rigid Group ${i + 1}`,
      members: membersOf(g),
    })),
    contactSets: rowsOf(row, 'contactSets').map((g, i) => ({
      id: g.id as string,
      label: `Contact Set ${i + 1}`,
      members: membersOf(g),
    })),
    positions: rowsOf(row, 'positions').map((p) => ({ id: p.id as string, name: String(p.name) })),
    activePosition:
      isPlainObject(row.activePosition) && isPlainObject(row.activePosition.position)
        ? String(row.activePosition.position.id)
        : null,
    explodedViews: rowsOf(row, 'explodedViews').map((e) => ({ id: e.id as string, name: String(e.name) })),
  };
}

/** The instance a display index stands for, when it is a top-level instance row. */
export function instanceAt(display: Display | null, assembly: string, index: number): string | null {
  const inst = display?.assemblies.find((a) => a.id === assembly)?.instances[index];
  return inst ? instanceOfPath(inst.path) : null;
}

/** The assembly's own instance row a display instance is placed by: the first step of its path (a copy's or a nested instance's too). */
export function rowInstanceAt(display: Display | null, assembly: string, index: number): string | null {
  const inst = display?.assemblies.find((a) => a.id === assembly)?.instances[index];
  const first = isPlainObject(inst?.path) && Array.isArray(inst.path.path) ? (inst.path.path as Json[])[0] : undefined;
  return isPlainObject(first) && isPlainObject(first.instance) && typeof first.instance.id === 'string'
    ? first.instance.id
    : null;
}

/** The display indices of an instance row's placed copies (one for a part, several for a nested assembly). */
export function indicesOf(display: Display | null, assembly: string, instance: string): number[] {
  const shown = display?.assemblies.find((a) => a.id === assembly);
  return (shown?.instances ?? []).flatMap((inst, i) => {
    const first = isPlainObject(inst.path) && Array.isArray(inst.path.path) ? (inst.path.path as Json[])[0] : undefined;
    return isPlainObject(first) && isPlainObject(first.instance) && first.instance.id === instance ? [i] : [];
  });
}
