/**
 * Body colours and visibility, and the visibility of what a feature shows
 * (a sketch, a construction plane), as attributes (16.1) the browser's eye
 * toggles and colour menu write.
 *
 * One attribute per target holds every property set on it, so setting a
 * property edits the attribute already there, and clearing the last one
 * removes it. A body target is the record a pick of the body writes; two
 * records name the same body when their finest names agree. An attribute set
 * before a split divided its body is on every piece (16.1), so a piece's own
 * colour, name or visibility goes on an attribute of its own, which wins;
 * its `defaults` gives a piece the default colour or name back.
 */
import { isPlainObject } from '@tweakcad/format';
import type { CommandResult, Doc, Editor, Json } from '@tweakcad/editor';
import { partOf } from './features';
import { namesEverySplit, sameReference } from './references';
import type { StandardDatum, StandardPlane } from './selection';

/** The swatches the body menu offers. */
export const BODY_COLOR_SWATCHES: readonly { color: string; name: string }[] = [
  { color: '#e53935', name: 'Red' },
  { color: '#fb8c00', name: 'Orange' },
  { color: '#fdd835', name: 'Yellow' },
  { color: '#43a047', name: 'Green' },
  { color: '#00acc1', name: 'Teal' },
  { color: '#1e88e5', name: 'Blue' },
  { color: '#8e24aa', name: 'Purple' },
  { color: '#d81b60', name: 'Pink' },
  { color: '#6d4c41', name: 'Brown' },
  { color: '#757575', name: 'Grey' },
  { color: '#212121', name: 'Black' },
  { color: '#fafafa', name: 'White' },
];

export type AttributeTarget =
  | { feature: string }
  | { part: string }
  | {
      reference: Json;
      names: Json;
      /** For a body a join made, the identities merged into it, which Show and Hide act on too. */
      merged?: readonly { reference: Json; names: Json }[];
    };

function attributesOf(doc: Doc, part: string): Json[] {
  const row = partOf(doc, part);
  return Array.isArray(row?.attributes) ? (row.attributes as Json[]) : [];
}

function finestOf(reference: unknown): string | undefined {
  const id = isPlainObject(reference) && isPlainObject(reference.entity) ? reference.entity.id : undefined;
  return Array.isArray(id) && typeof id.at(-1) === 'string' ? (id.at(-1) as string) : undefined;
}

/** The attribute of `part` whose target is `target`, if any. */
export function attributeFor(doc: Doc, part: string, target: AttributeTarget): Json | undefined {
  return attributesOf(doc, part).find((a) => {
    const t = a.target as Json | undefined;
    return matches(t, target) && (!('reference' in target) || namesEverySplit(t as Json, target.reference));
  });
}

/**
 * The attribute set on the entity `target`, a piece, was divided from, before
 * the split: it names the piece's name but not each split the piece's record
 * names.
 */
function dividedFrom(doc: Doc, part: string, target: AttributeTarget): Json | undefined {
  if (!('reference' in target)) return undefined;
  return attributesOf(doc, part).find((a) => {
    const t = a.target as Json | undefined;
    return t !== undefined && matches(t, target) && !namesEverySplit(t, target.reference);
  });
}

/** Whether an attribute's target `t` names `target`, a piece of it or the entity a piece came from. */
function matches(t: Json | undefined, target: AttributeTarget): boolean {
  if ('part' in target)
    return isPlainObject(t?.object) && isPlainObject(t.object.part) && t.object.part.id === target.part;
  if ('feature' in target)
    return isPlainObject(t?.object) && isPlainObject(t.object.feature) && t.object.feature.id === target.feature;
  const standard =
    isPlainObject(target.reference) && isPlainObject(target.reference.standard)
      ? target.reference.standard.name
      : undefined;
  if (standard !== undefined) return isPlainObject(t?.standard) && t.standard.name === standard;
  // The pieces of a split share their names: a piece's attribute is told apart by the side of the split it lies on.
  return finestOf(target.reference) !== undefined && t !== undefined && sameReference(t, target.reference);
}

function literal(editor: Editor, text: string): Json {
  return { id: editor.newId('val'), def: { expr: { text, grammar: 1, refs: {} } } };
}

/** The properties whose default a piece's attribute can stand for in `defaults` (16.1). */
const DEFAULTABLE = ['color', 'name'];

/** The properties an attribute's `defaults` clears. */
function defaultsOf(attribute: Json | undefined): string[] {
  const set = (attribute?.defaults as Json | undefined)?.set;
  return Array.isArray(set) ? set.filter((m): m is string => typeof m === 'string') : [];
}

/**
 * Sets one property of `target`'s attribute to the literal `text`, or with
 * null clears it: an edit of the attribute already there, a new attribute,
 * or the attribute removed when it would set nothing. Cleared on a piece
 * whose colour or name the attribute set before its split gives, the
 * property goes in the piece's own `defaults`, so it clears on that piece
 * alone; set again, it leaves them.
 */
export function setProperty(
  editor: Editor,
  part: string,
  target: AttributeTarget,
  property: string,
  text: string | null,
  label: string,
): CommandResult {
  const doc = editor.document;
  const existing = attributeFor(doc, part, target);
  const names = 'reference' in target ? target.names : undefined;
  const inherited =
    text === null &&
    DEFAULTABLE.includes(property) &&
    property in (((dividedFrom(doc, part, target)?.properties as Json | undefined) ?? {}) as Json);
  if (existing) {
    const props = (existing.properties as Json | undefined) ?? {};
    const defaults = defaultsOf(existing);
    if (text === null) {
      const has = property in props;
      const wants = inherited && !defaults.includes(property);
      if (!has && !wants) return { ok: true, label, changed: false };
      const nextDefaults = wants ? [...defaults, property] : defaults;
      if (Object.keys(props).length === (has ? 1 : 0) && nextDefaults.length === 0)
        return editor.dispatch({ type: 'removeAttribute', attribute: String(existing.id) });
      return editor.dispatch({
        type: 'editAttribute',
        attribute: String(existing.id),
        ...(has ? { unset: [property] } : {}),
        ...(wants ? { defaults: nextDefaults } : {}),
      });
    }
    // The same text again on an object target writes nothing; a reference target may still take fresher names.
    const current = (((props[property] as Json | undefined)?.def as Json | undefined)?.expr as Json | undefined)?.text;
    const cleared = defaults.includes(property);
    if (!names && !cleared && current === text) return { ok: true, label, changed: false };
    return editor.dispatch({
      type: 'editAttribute',
      attribute: String(existing.id),
      set: { [property]: literal(editor, text) },
      ...(cleared ? { defaults: defaults.filter((d) => d !== property) } : {}),
      ...(names ? { names } : {}),
    });
  }
  if (text === null && !inherited) return { ok: true, label, changed: false };
  const attribute = {
    id: editor.newId('attr'),
    target:
      'feature' in target
        ? { object: { feature: { id: target.feature } } }
        : 'part' in target
          ? { object: { part: { id: target.part } } }
          : target.reference,
    properties: text === null ? {} : { [property]: literal(editor, text) },
    ...(text === null ? { defaults: { set: [property] } } : {}),
  };
  return editor.dispatch({ type: 'addAttribute', owner: part, attribute, ...(names ? { names } : {}) });
}

/**
 * Hides or shows a part, a body or what a feature shows; shown is the
 * default, so showing clears the property. Showing something inside a
 * hidden part shows the part too, in the same undo step, so it is drawn.
 * A body a join made shows while any identity it holds does, so Hide and
 * Show act on its own identity and each one `merged` names.
 */
export function setVisible(editor: Editor, part: string, target: AttributeTarget, visible: boolean): CommandResult {
  const label = visible ? 'Show' : 'Hide';
  const targets: AttributeTarget[] = 'reference' in target ? [target, ...(target.merged ?? [])] : [target];
  // Shown is the default, but a piece the attribute set before its split hides is shown by one of its own.
  const set = (t: AttributeTarget) =>
    setProperty(
      editor,
      part,
      t,
      'visible',
      visible ? (hidesPiece(editor.document, part, t) ? 'true' : null) : 'false',
      label,
    );
  const showPart = visible && !('part' in target) && partHidden(editor.document, part);
  if (targets.length === 1 && !showPart) return set(target);
  return editor.transaction(label, () => {
    let changed = false;
    for (const t of targets) {
      const r = set(t);
      if (!r.ok) return r;
      changed ||= r.changed;
    }
    if (showPart) {
      const whole = setProperty(editor, part, { part }, 'visible', null, label);
      if (!whole.ok) return whole;
      changed = true;
    }
    return { ok: true, label, changed };
  });
}

/** Whether the attribute set before a split divided `target`'s entity hides it, `target` being a piece. */
function hidesPiece(doc: Doc, part: string, target: AttributeTarget): boolean {
  const v = (dividedFrom(doc, part, target)?.properties as Json | undefined)?.visible as Json | undefined;
  const text = ((v?.def as Json | undefined)?.expr as Json | undefined)?.text;
  return typeof text === 'string' && text.trim() === 'false';
}

/** Colours a body, or with null gives it the default colour again. */
export function setColor(editor: Editor, part: string, target: AttributeTarget, color: string | null): CommandResult {
  return setProperty(
    editor,
    part,
    target,
    'color',
    color === null ? null : JSON.stringify(color.toLowerCase()),
    'Color',
  );
}

/** Names a body; an empty name, or null, gives it its numbered name again. */
export function setName(editor: Editor, part: string, target: AttributeTarget, name: string | null): CommandResult {
  const text = name === null || name.trim() === '' ? null : JSON.stringify(name.trim());
  return setProperty(editor, part, target, 'name', text, 'Rename');
}

/** Whether an attribute on the feature hides what it shows. */
export function featureHidden(doc: Doc, part: string, feature: string): boolean {
  const props = attributeFor(doc, part, { feature })?.properties as Json | undefined;
  const v = props?.visible as Json | undefined;
  const text = ((v?.def as Json | undefined)?.expr as Json | undefined)?.text;
  return typeof text === 'string' && text.trim() === 'false';
}

/** Whether an attribute on the part hides it, every body and everything its features show. */
export function partHidden(doc: Doc, part: string): boolean {
  const props = attributeFor(doc, part, { part })?.properties as Json | undefined;
  const v = props?.visible as Json | undefined;
  const text = ((v?.def as Json | undefined)?.expr as Json | undefined)?.text;
  return typeof text === 'string' && text.trim() === 'false';
}

/**
 * Runs `set` on each part as one undo step; a refusal takes back the parts
 * set before it and is returned.
 */
function eachPart(
  editor: Editor,
  parts: readonly string[],
  label: string,
  set: (part: string) => CommandResult,
): CommandResult {
  let refused: CommandResult | undefined;
  try {
    return editor.transaction(label, () => {
      let changed = false;
      for (const part of parts) {
        const r = set(part);
        if (!r.ok) throw (refused = r);
        changed ||= r.changed;
      }
      return { ok: true, label, changed } as CommandResult;
    });
  } catch (e) {
    if (refused && e === refused) return refused;
    throw e;
  }
}

/** Hides or shows whole parts as one undo step. */
export function setPartsVisible(editor: Editor, parts: readonly string[], visible: boolean): CommandResult {
  return eachPart(editor, parts, visible ? 'Show' : 'Hide', (part) => setVisible(editor, part, { part }, visible));
}

/** A part's place in a bill of materials (16.1): made, bought, or there only for fit. */
export type BomKind = 'normal' | 'purchased' | 'reference';

export const BOM_KINDS: readonly { kind: BomKind; label: string }[] = [
  { kind: 'normal', label: 'Normal' },
  { kind: 'purchased', label: 'Purchased' },
  { kind: 'reference', label: 'Reference' },
];

/** A part's kind, from the `bom` property of an attribute on the part; normal without one. */
export function bomOf(doc: Doc, part: string): BomKind {
  const props = attributeFor(doc, part, { part })?.properties as Json | undefined;
  const v = props?.bom as Json | undefined;
  const text = ((v?.def as Json | undefined)?.expr as Json | undefined)?.text;
  if (typeof text !== 'string') return 'normal';
  try {
    const kind: unknown = JSON.parse(text);
    return kind === 'purchased' || kind === 'reference' ? kind : 'normal';
  } catch {
    return 'normal';
  }
}

/** Sets the kind of each part as one undo step; normal is the default, so it clears the property. */
export function setBom(editor: Editor, parts: readonly string[], kind: BomKind): CommandResult {
  const label = `Mark ${BOM_KINDS.find((k) => k.kind === kind)?.label ?? kind}`;
  return eachPart(editor, parts, label, (part) =>
    setProperty(editor, part, { part }, 'bom', kind === 'normal' ? null : JSON.stringify(kind), label),
  );
}

/** What a part's Origin holds: the standard planes, axes and the origin point. */
export type OriginItem = StandardPlane | StandardDatum;

export const ORIGIN_ITEMS: readonly OriginItem[] = ['xy', 'xz', 'yz', 'x', 'y', 'z', 'origin'];

const originTarget = (name: string): AttributeTarget => ({ reference: { standard: { name } }, names: {} });

/** The origin items of a part that show: an attribute on each says so (hidden is the default). */
export function originShown(doc: Doc, part: string): Set<OriginItem> {
  return new Set(
    ORIGIN_ITEMS.filter((name) => {
      const props = attributeFor(doc, part, originTarget(name))?.properties as Json | undefined;
      const v = props?.visible as Json | undefined;
      const text = ((v?.def as Json | undefined)?.expr as Json | undefined)?.text;
      return typeof text === 'string' && text.trim() === 'true';
    }),
  );
}

/** Shows or hides origin items of a part, kept in the document as attributes on them, as one undo step. */
export function setOriginShown(
  editor: Editor,
  part: string,
  items: readonly OriginItem[],
  shown: boolean,
): CommandResult {
  const label = shown ? 'Show origin' : 'Hide origin';
  return editor.transaction(label, () => {
    let last: CommandResult = { ok: true, label, changed: false };
    for (const name of items) {
      last = setProperty(editor, part, originTarget(name), 'visible', shown ? 'true' : null, label);
      if (!last.ok) return last;
    }
    return last;
  });
}
