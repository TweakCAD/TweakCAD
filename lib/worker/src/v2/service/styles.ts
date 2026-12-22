/**
 * Appearance and visibility from a part's attributes (16.1). A property set
 * on a face wins over its body's, a body's over the feature's that created
 * the body, that over what a derived body takes from its source body (its
 * colour, opacity, filament slot and name, as its source build shows them),
 * and that over the part's. After a join an attribute whose
 * target resolves directly wins over one that reaches the body only through
 * an alias; among those, the alias created first wins. An entity is shown
 * when no `visible` along its path is false. A body a join made holds several
 * identities, its own and those merged into it: it is hidden of its own only
 * when each of them is, so it shows while any body that went into it was
 * shown, and Hide or Show on it acts on all of them. An attribute set on an
 * entity before a split divided it is on every piece; one set on a piece
 * wins over it, and one whose `defaults` names a property clears that
 * property on the piece.
 */
import {
  ValuePause,
  finest,
  nameHash,
  namesAlias,
  namesDirectly,
  resolve,
  type EntityRecord,
  type NamedEntity,
  type NamedState,
  type ShapeKey,
} from '@tweakcad/format';
import { FLAG, INTEGER, RATIO, TEXT, type Evaluation, type Json } from '../context';

/** The colour a 3MF export gives a body no attribute colours, when other bodies are coloured. */
export const EXPORT_DEFAULT_COLOR = '#6699cc';

/** The properties one attribute sets, read. Absent: not set. */
export interface Properties {
  color?: string;
  opacity?: number;
  visible?: boolean;
  filamentSlot?: number;
  name?: string;
  /** What the part is in a bill of materials: one made, one bought, or one there only for fit. */
  bom?: BomKind;
}

/** A part's place in a bill of materials (16.1); absent, `normal`. */
export type BomKind = 'normal' | 'purchased' | 'reference';
const BOM_KINDS: readonly string[] = ['normal', 'purchased', 'reference'];

const TARGETS: Record<keyof Properties, { type: string; quantity?: string }> = {
  color: TEXT,
  opacity: RATIO,
  visible: FLAG,
  filamentSlot: INTEGER,
  name: TEXT,
  bom: TEXT,
};

/** An attribute's properties that evaluate; one that does not is left unset. */
export function readProperties(ev: Evaluation, row: Json): Properties {
  const out: Properties = {};
  const props = (row.properties as Json | undefined) ?? {};
  for (const [name, target] of Object.entries(TARGETS) as [keyof Properties, (typeof TARGETS)[keyof Properties]][]) {
    if (!(name in props)) continue;
    try {
      const v = ev.values.literal(props[name], target as never);
      if (name === 'color' && typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v)) out.color = v.toLowerCase();
      else if (name === 'opacity' && typeof v === 'number') out.opacity = Math.max(0, Math.min(1, v));
      else if (name === 'visible' && typeof v === 'boolean') out.visible = v;
      else if (name === 'filamentSlot' && typeof v === 'number') out.filamentSlot = v;
      else if (name === 'name' && typeof v === 'string') out.name = v;
      else if (name === 'bom' && typeof v === 'string' && BOM_KINDS.includes(v)) out.bom = v as BomKind;
    } catch (e) {
      if (!(e instanceof ValuePause)) throw e;
    }
  }
  return out;
}

/** The properties an attribute's `defaults` clears on its target (16.1): its colour and name. */
export function readDefaults(row: Json): (keyof Properties)[] {
  const members = ((row.defaults as Json | undefined)?.set as unknown[] | undefined) ?? [];
  return members.filter((m): m is 'color' | 'name' => m === 'color' || m === 'name');
}

/** The properties a derived body takes from its source body. */
export function inheritable(from: Properties): Properties {
  const out: Properties = {};
  if (from.color !== undefined) out.color = from.color;
  if (from.opacity !== undefined) out.opacity = from.opacity;
  if (from.filamentSlot !== undefined) out.filamentSlot = from.filamentSlot;
  if (from.name !== undefined) out.name = from.name;
  return out;
}

/** Fills what `into` lacks from `from`. */
function under(into: Properties, from: Properties | undefined): Properties {
  if (!from) return into;
  const out: Properties = { ...into };
  for (const k of Object.keys(from) as (keyof Properties)[])
    if (out[k] === undefined) (out as Record<string, unknown>)[k] = from[k];
  return out;
}

/** The attributes of one part, resolved against one state of it. */
export class PartStyles {
  private readonly part: Properties = {};
  private readonly features = new Map<string, Properties>();
  /** By sub-shape key: properties set directly, then through aliases ordered by creation. */
  private readonly direct = new Map<ShapeKey, Properties>();
  /** By sub-shape key: properties set directly on the entity a piece was divided from, under its own. */
  private readonly divided = new Map<ShapeKey, Properties>();
  /** By sub-shape key: properties its own attributes clear (`defaults`), which it takes from none set before a split. */
  private readonly cleared = new Map<ShapeKey, Set<keyof Properties>>();
  private readonly aliased = new Map<ShapeKey, { rank: [number, string]; props: Properties }[]>();
  /** By sub-shape key: the indices of its aliases an attribute hides. */
  private readonly hiddenAliases = new Map<ShapeKey, Set<number>>();
  private visibleFalse = { part: false };
  /** The part's Split Body features, whose negative pieces are copies of the bodies they divide. */
  private readonly splits: string[];

  constructor(
    private readonly ev: Evaluation,
    row: Json,
    private readonly state: NamedState,
    /** What a derived body takes from its source body; absent for a body not derived. */
    private readonly inherited: (body: NamedEntity) => Properties | undefined = () => undefined,
  ) {
    const ordinals = new Map(((row.timeline as Json[]) ?? []).map((f, i) => [f.id as string, i]));
    this.splits = ((row.timeline as Json[]) ?? []).filter((f) => f.type === 'core.split').map((f) => f.id as string);
    const sets = new Map(
      ((row.sets as Json[]) ?? []).map((s) => [s.id as string, ((s.members as Json)?.set as Json[]) ?? []]),
    );
    for (const attr of (row.attributes as Json[]) ?? []) {
      const props = readProperties(ev, attr);
      const defaults = readDefaults(attr);
      for (const target of this.expand(attr.target as Json, sets)) this.apply(target, props, ordinals, defaults);
    }
    this.visibleFalse.part = this.part.visible === false;
  }

  /** A selection target as its members. */
  private expand(target: Json, sets: Map<string, Json[]>, depth = 0): Json[] {
    const selection = target.selection as Json | undefined;
    if (!selection || depth > 8) return [target];
    return (sets.get(selection.id as string) ?? []).flatMap((m) => this.expand(m, sets, depth + 1));
  }

  private apply(
    target: Json,
    props: Properties,
    ordinals: Map<string, number>,
    defaults: readonly (keyof Properties)[] = [],
  ): void {
    const object = target.object as Json | undefined;
    if (object?.part) {
      Object.assign(this.part, props);
      return;
    }
    if (object?.feature) {
      const id = (object.feature as Json).id as string;
      this.features.set(id, { ...this.features.get(id), ...props });
      return;
    }
    const record = target.entity as EntityRecord | undefined;
    if (!record) return;
    // A Split Body's negative piece is a copy of what it divides (9.5): a piece, as in 16.1.
    for (const copy of this.splitCopies(record)) {
      const found = resolve(copy, this.state, this.ev.adapter);
      const pieces = found.outcome === 'same' ? found.entities : this.targetsOf(copy).entities;
      for (const e of pieces) this.divided.set(e.key, { ...this.divided.get(e.key), ...props });
    }
    const hash = finest(record.id);
    const { entities, divided } = this.targetsOf(record);
    for (const e of entities) {
      if (namesDirectly(record, e, this.state)) {
        const into = divided ? this.divided : this.direct;
        into.set(e.key, { ...into.get(e.key), ...props });
        if (!divided && defaults.length > 0)
          this.cleared.set(e.key, new Set([...(this.cleared.get(e.key) ?? []), ...defaults]));
        continue;
      }
      if (props.visible === false) {
        const hidden = this.hiddenAliases.get(e.key) ?? new Set<number>();
        e.aliases.forEach((alias, i) => {
          if (namesAlias(record, alias, this.state)) hidden.add(i);
        });
        this.hiddenAliases.set(e.key, hidden);
      }
      const level = this.ev.names.get(hash) as Json | undefined;
      const feature = ((level?.feature as Json | undefined)?.id as string | undefined) ?? '';
      const list = this.aliased.get(e.key) ?? [];
      list.push({ rank: [ordinals.get(feature) ?? Number.MAX_SAFE_INTEGER, hash], props });
      list.sort((a, b) => a.rank[0] - b.rank[0] || (a.rank[1] < b.rank[1] ? -1 : a.rank[1] > b.rank[1] ? 1 : 0));
      this.aliased.set(e.key, list);
    }
  }

  /**
   * The record as each Split Body's negative piece names its entity: every
   * name, its neighbours' too, chained with that split's copy step, as a copy
   * in place names what it copies (9.5), through any split of a split. Only
   * names the build holds: a split that copied nothing the record names gives
   * none.
   */
  private splitCopies(record: EntityRecord): EntityRecord[] {
    const { names } = this.ev;
    const chained = (hash: string, split: string): string | null => {
      const level = names.get(hash);
      if (level === null || typeof level !== 'object' || Array.isArray(level)) return null;
      const chain = Array.isArray(level.chain) ? level.chain : [];
      const copied = nameHash({ ...level, chain: [...chain, { op: { id: split }, key: { split: {} } }] });
      return names.has(copied) ? copied : null;
    };
    const out: EntityRecord[] = [];
    let wave: EntityRecord[] = [record];
    while (wave.length > 0) {
      const next: EntityRecord[] = [];
      for (const r of wave)
        for (const split of this.splits) {
          const id = r.id.map((h) => chained(h, split));
          if (id.length === 0 || id.some((h) => h === null)) continue;
          // Its neighbours were copied with it; one that was not keeps its name.
          const near = (h: string) => chained(h, split) ?? h;
          next.push({
            ...r,
            id: id as string[],
            nb: { set: r.nb.set.map(near) },
            side: r.side.map((e) => ({ ...e, of: near(e.of) })),
          });
        }
      out.push(...next);
      wave = next;
    }
    return out;
  }

  /**
   * The entities an attribute's record sets properties on: the one it
   * resolves to, or, for one entity divided since it was picked, every piece
   * (16.1), `divided`: each piece names the entity's name, as its own or as
   * an identity merged into it, and its side of each split the record names.
   */
  private targetsOf(record: EntityRecord): { entities: readonly NamedEntity[]; divided: boolean } {
    const none = { entities: [], divided: false };
    const found = resolve(record, this.state, this.ev.adapter);
    if (found.outcome === 'same') return { entities: found.entities, divided: false };
    if (found.outcome === 'gone' || record.n !== 1) return none;
    const recorded = new Set(record.branch.map((b) => b.split.id));
    const pieces = found.suggestions;
    const divided = pieces.every(
      (e) =>
        (namesDirectly(record, e, this.state) || e.aliases.some((a) => namesAlias(record, a, this.state))) &&
        e.branch.some((b) => !recorded.has(b.split)),
    );
    return divided ? { entities: pieces, divided } : none;
  }

  /**
   * What is set directly on one entity: on it, over what is set on the entity
   * it was divided from, less what its own attributes clear.
   */
  private set(key: ShapeKey): Properties {
    const cleared = this.cleared.get(key);
    const before = Object.fromEntries(
      Object.entries(this.divided.get(key) ?? {}).filter(([k]) => !cleared?.has(k as keyof Properties)),
    ) as Properties;
    return under({ ...this.direct.get(key) }, before);
  }

  /** What is set on one entity itself: directly, then through its aliases. */
  private own(key: ShapeKey): Properties {
    let out: Properties = this.set(key);
    for (const a of this.aliased.get(key) ?? []) out = under(out, a.props);
    return out;
  }

  /** A body's properties: its own, then its feature's, then its source body's when derived, then the part's. */
  body(body: NamedEntity): Properties {
    const props = under(
      under(under(this.own(body.key), this.features.get(body.createdBy)), this.inherited(body)),
      this.part,
    );
    // Visibility is not inherited by precedence: any false along the path hides it.
    const aliasesHidden = this.hiddenAliases.get(body.key);
    const hidden =
      (this.set(body.key).visible === false && body.aliases.every((_, i) => aliasesHidden?.has(i))) ||
      this.features.get(body.createdBy)?.visible === false ||
      this.visibleFalse.part;
    return { ...props, visible: !hidden };
  }

  /** A face's properties over its body's. */
  face(face: NamedEntity, body: Properties): Properties {
    const own = this.own(face.key);
    const props = under(own, body);
    return { ...props, visible: body.visible !== false && own.visible !== false };
  }

  /** The part's place in a bill of materials, from an attribute on the part. */
  get bom(): BomKind {
    return this.part.bom ?? 'normal';
  }

  /** Whether something a feature made (a sketch, a construction output) is shown. */
  featureShown(feature: string): boolean {
    return !this.visibleFalse.part && this.features.get(feature)?.visible !== false;
  }
}
