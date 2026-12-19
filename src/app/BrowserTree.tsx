/**
 * The browser panel: the document, its parameters and its parts, and for
 * each part its origin (the standard planes, axes and point), sketches,
 * construction, derived components and bodies (an import that made several
 * as one node). The timeline is the bar at the bottom. A feature's pause
 * shows as a build failure does, with the message as its tooltip; one that
 * built but not as authored shows amber, with the warning.
 */
import { Fragment, forwardRef, useEffect, useRef, useState } from 'react';
import {
  Box,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Crosshair,
  Eye,
  EyeOff,
  FileBox,
  Layers,
  Pause,
  PenLine,
  Pencil,
  Plus,
  Ruler,
  Settings,
  SquareDashed,
  Trash2,
  ArrowUp,
  ArrowDown,
  StepBack,
  StepForward,
  Type,
  Move,
  Copy,
  Ungroup,
  Group,
  Lock,
  LockOpen,
  ArrowDownToLine,
  Puzzle,
  Snowflake,
  Folder,
  FolderPlus,
  FolderInput,
  FolderOutput,
  ShoppingCart,
  CircleDashed,
  Check,
} from 'lucide-react';
import { BODY_COLOR_SWATCHES, BOM_KINDS, type BomKind } from './attributes';
import { useKeptInWindow } from './menuPlacement';
import { ORIGIN_ITEMS, type OriginItem } from './attributes';
import { DOCUMENT_NODE, setAllOpen, toggleNode, useTreeOpen } from './treeOpen';
import {
  ExtrudeIcon,
  RevolveIcon,
  FeatureSuppressedIcon,
  FeatureWarningIcon,
  featureTypeColors,
  getFeatureIcon,
} from '../icons/cadIcons.tsx';
import { bodyGroups, bodyRowsClick, componentsOf, contextBodies, rowOf } from './browserActions';
import {
  dropCommand,
  folderTree,
  moveCommand,
  moveTargets,
  type DropTarget,
  type FolderCommand,
  type TreeCommand,
  type TreeFolder,
  type TreeThing,
} from './folders';
import { featureTypeLabel, type FeatureRow, type PartView } from './features';
import { editableInPanel } from './modeling/panelTypes';
import { freezable } from './modeling/freeze';
import { VIEW_FEATURE_ACTIONS } from './storage/preview';
import type { StandardDatum, StandardPlane } from './selection';
import { T, tint } from './theme/tokens';
import { useAppSettings } from '../hooks/useAppSettings';
import { DEFAULT_BODY_COLORS } from './viewport/style';
import { H } from './theme/hues';
import { closeOnEscape } from '../components/escape';

export type FeatureAction =
  | 'editSketch'
  | 'editFeature'
  | 'extrude'
  | 'revolve'
  | 'rename'
  | 'suppress'
  | 'unsuppress'
  | 'freeze'
  | 'unfreeze'
  | 'rollHere'
  | 'rollEnd'
  | 'moveUp'
  | 'moveDown'
  | 'group'
  | 'ungroup'
  | 'exportDxf'
  | 'exportSvg'
  | 'editComponent'
  | 'duplicateComponent'
  | 'delete';

/** What the menu of a group node does; the group's id comes with it. */
export type GroupAction = 'renameGroup' | 'ungroup';

/** What a body's menu, or an import's node, does to its bodies. */
export type BodyAction =
  | { kind: 'visible'; visible: boolean }
  | { kind: 'color'; color: string | null }
  /** A body's own name; empty gives it its numbered name again. */
  | { kind: 'rename'; name: string }
  | { kind: 'move' }
  /** Move with Copy on. */
  | { kind: 'duplicate' }
  /** An import placed in one step, all its bodies together: centred on the origin, or resting on the XY plane. */
  | { kind: 'place'; to: 'origin' | 'xy' }
  | { kind: 'remove' };

export interface MenuEntry {
  action: FeatureAction;
  label: string;
  danger?: boolean;
}

/**
 * The context menu of a top-level feature at `index` of a timeline of
 * `count`, rolled back to `rollbackIndex`. `grouping` offers Group when
 * several features are selected, and Ungroup for a feature in a group.
 */
export function featureMenu(
  row: FeatureRow,
  index: number,
  count: number,
  rollbackIndex: number,
  grouping: { canGroup?: boolean; grouped?: boolean } = {},
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (row.type === 'core.sketch') {
    entries.push(
      { action: 'editSketch', label: 'Edit Sketch' },
      { action: 'extrude', label: 'Extrude' },
      { action: 'revolve', label: 'Revolve' },
    );
    entries.push({ action: 'exportDxf', label: 'Export DXF...' }, { action: 'exportSvg', label: 'Export SVG...' });
  }
  if (editableInPanel(row.type) && !row.frozen) entries.push({ action: 'editFeature', label: 'Edit Feature' });
  if (row.component) entries.push({ action: 'editComponent', label: 'Edit Component...' });
  if (row.type === 'core.derive') entries.push({ action: 'duplicateComponent', label: 'Duplicate Component' });
  entries.push({ action: 'rename', label: 'Rename' });
  entries.push(
    row.suppressed ? { action: 'unsuppress', label: 'Unsuppress' } : { action: 'suppress', label: 'Suppress' },
  );
  // A top-level feature that built is frozen as it built; a frozen one is made live again.
  if (index >= 0 && freezable(row.type)) {
    if (row.frozen) entries.push({ action: 'unfreeze', label: 'Unfreeze' });
    else if (row.status === 'success') entries.push({ action: 'freeze', label: 'Freeze' });
  }
  if (index >= 0) {
    if (rollbackIndex !== index + 1) entries.push({ action: 'rollHere', label: 'Roll Back to Here' });
    if (rollbackIndex < count) entries.push({ action: 'rollEnd', label: 'Roll to End' });
    if (index > 0) entries.push({ action: 'moveUp', label: 'Move Earlier' });
    if (index < count - 1) entries.push({ action: 'moveDown', label: 'Move Later' });
    if (grouping.canGroup) entries.push({ action: 'group', label: 'Group Selected' });
    if (grouping.grouped) entries.push({ action: 'ungroup', label: 'Ungroup' });
  }
  entries.push({ action: 'delete', label: 'Delete', danger: true });
  return entries;
}

/**
 * What a body's menu offers for the feature that made it: Edit Feature (or
 * Edit Component and Duplicate Component for a derived component), then
 * Suppress or Unsuppress and Delete Feature. An import has no inputs to
 * edit, and is not suppressed from its bodies, which would leave none to
 * unsuppress it from.
 */
/** The menu entries offered: on a read-only preview only what writes nothing; with the marker fixed, no rollback moves. */
export function allowedEntries(entries: MenuEntry[], o: { readOnly: boolean; markerLocked: boolean }): MenuEntry[] {
  return entries.filter(
    (x) =>
      (!o.readOnly || VIEW_FEATURE_ACTIONS.has(x.action)) &&
      (!o.markerLocked || (x.action !== 'rollHere' && x.action !== 'rollEnd')),
  );
}

export function bodyFeatureMenu(row: FeatureRow): { edit: MenuEntry[]; state: MenuEntry[] } {
  const edit: MenuEntry[] = [];
  if (row.type === 'core.derive') {
    if (row.component) edit.push({ action: 'editComponent', label: 'Edit Component...' });
    edit.push({ action: 'duplicateComponent', label: 'Duplicate Component' });
  } else if (editableInPanel(row.type) && !row.frozen) edit.push({ action: 'editFeature', label: 'Edit Feature' });
  const state: MenuEntry[] = [];
  if (row.type !== 'core.import')
    state.push(
      row.suppressed ? { action: 'unsuppress', label: 'Unsuppress' } : { action: 'suppress', label: 'Suppress' },
    );
  state.push({ action: 'delete', label: 'Delete Feature', danger: true });
  return { edit, state };
}

const MENU_ICONS: Record<FeatureAction, React.ReactNode> = {
  editSketch: <Pencil size={14} />,
  editFeature: <Pencil size={14} />,
  extrude: <ExtrudeIcon size={14} />,
  revolve: <RevolveIcon size={14} />,
  rename: <Type size={14} />,
  suppress: <Pause size={14} />,
  unsuppress: <Pause size={14} />,
  freeze: <Snowflake size={14} />,
  unfreeze: <Snowflake size={14} />,
  rollHere: <StepBack size={14} />,
  rollEnd: <StepForward size={14} />,
  moveUp: <ArrowUp size={14} />,
  moveDown: <ArrowDown size={14} />,
  group: <Group size={14} />,
  ungroup: <Ungroup size={14} />,
  exportDxf: <FileBox size={14} />,
  exportSvg: <FileBox size={14} />,
  editComponent: <Puzzle size={14} />,
  duplicateComponent: <Puzzle size={14} />,
  delete: <Trash2 size={14} />,
};

export interface BrowserBody {
  /** The body's key in the shown display; -1 when the shown display (a preview) does not hold it. */
  key: number;
  /** Its identity, the same in a preview's display and the committed one. */
  id: string;
  name: string;
  feature: string;
  /** Absent when no attribute colours it: it shows in the default body colour. */
  color?: string;
  visible: boolean;
}

/** What the browser hangs on a part's, assembly's, library entry's or folder's row: dragging, dropping and its menu. */
export interface TreeRowHooks {
  rowProps?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
  /** A drop here would put the dragged row into this one, or before it. */
  dropHint?: 'into' | 'before' | null;
  onContextMenu?: (e: React.MouseEvent) => void;
  /** The row's name is being edited: the field in place of its label, and where the new name goes (null: kept). */
  rename?: (name: string | null) => void;
}

/** The keys an action on body rows acts on; a row the shown display (a preview) lacks has none. */
const keysOf = (b: BrowserBody): number[] => (b.key >= 0 ? [b.key] : []);

export interface BrowserTreeProps {
  documentName: string;
  parts: (PartView & { bodies: BrowserBody[]; configuration?: { options: string[]; active: string | null } })[];
  /** The document's parameters and the shown part's: each one's value now, its expression, and the configuration row that sets it. */
  parameters: { id: string; name: string; value: string; text: string; configured: string | null }[];
  onEditParameters: () => void;
  onSetConfiguration: (part: string, option: string) => void;
  onToggleFeatureVisible: (feature: string, visible: boolean) => void;
  /** A body menu's or an import node's action on its bodies, by key, with the part they are listed under. */
  onBodyAction: (part: string, keys: readonly number[], action: BodyAction) => void;
  assemblies: { id: string; name: string }[];
  /**
   * Draws one assembly's own rows (instances, joints, positions) in place of
   * its plain name: its node at `depth`, with the hooks of its row.
   */
  renderAssembly?: (assembly: string, depth: number, row: TreeRowHooks) => React.ReactNode;
  /** The document's folders: they nest and hold parts, assemblies and library entries; an item in none shows at the top level. */
  folders?: readonly TreeFolder[];
  /** The library entries, listed where a folder holds them. */
  library?: readonly { id: string; name: string }[];
  /** Runs a folder command: a move by drag and drop or from a menu, a rename, a removal. */
  onFolderCommand?: (command: TreeCommand | readonly TreeCommand[]) => void;
  /** Adds a folder in `parent` (null: the top level) holding `members`; its id, or null when refused. */
  onNewFolder?: (parent: string | null, members: string[]) => string | null;
  /** Renames a part or an assembly. */
  onRenameItem?: (item: string, name: string) => void;
  /** Deletes a part or an assembly (what uses it decides whether it asks first, or refuses). */
  onDeleteItem?: (item: string) => void;
  /** A part's place in a bill of materials; parts not normal are marked. */
  bomOf?: (part: string) => BomKind;
  /** Sets the kind of parts: a part's menu sets its own, a folder's every part inside it. */
  onSetBom?: (parts: string[], kind: BomKind) => void;
  /** Whether a whole part is hidden. */
  partHidden?: (part: string) => boolean;
  /** Hides or shows whole parts: a part's eye sets its own, a folder's every part inside it. */
  onSetPartsVisible?: (parts: string[], visible: boolean) => void;
  /** The part new features go into. */
  activePart?: string | null;
  /** The part shown on its own; every other part offers Open. */
  openedPart?: string | null;
  onOpenPart?: (part: string) => void;
  /**
   * Makes a part the active one, or with null the whole design: each part's
   * radio, and the document's while `designActive` is given.
   */
  onActivatePart?: (part: string | null) => void;
  /** Whether the whole design shows with no part made active (the document's radio is on). */
  designActive?: boolean;
  /** The header's New Part, and a folder's New part here (the new part goes into that folder). */
  onNewPart?: (folder?: string) => void;
  selectedFeatures: ReadonlySet<string>;
  selectedKeys: ReadonlySet<number>;
  selectedStandard: ReadonlySet<StandardPlane>;
  selectedDatums: ReadonlySet<StandardDatum>;
  /** The origin items of a part that show, as its document keeps them. */
  originShown: (part: string) => ReadonlySet<OriginItem>;
  /** Shows or hides origin items of a part: the Origin node's eye sets all of them, each row's its own. */
  onSetOriginShown: (part: string, items: readonly OriginItem[], shown: boolean) => void;
  onSelectStandard: (name: StandardPlane, additive: boolean) => void;
  onSelectDatum: (name: StandardDatum, additive: boolean) => void;
  onSelectFeature: (feature: string, additive: boolean) => void;
  onSelectBody: (key: number, additive: boolean) => void;
  /** A right-click on a feature or body row, before its menu opens: the row to select, if anything is selected. */
  onMenuSelect: (item: { feature: string } | { key: number }) => void;
  /** A Shift-click on a body row: the rows from the one clicked last to this one. */
  onSelectBodies?: (keys: number[]) => void;
  onFeatureAction: (action: FeatureAction, feature: string) => void;
  /** A part's joint origin (7.1) opened for editing, or deleted. */
  onJointOrigin?: (part: string, origin: string, action: 'edit' | 'delete') => void;
  onRenameFeature: (feature: string, name: string) => void;
  /** The feature whose name is being edited (set from outside by a menu's Rename). */
  renaming: string | null;
  onRenamingChange: (feature: string | null) => void;
  /**
   * The document is a read-only preview: rows select and their menus offer
   * only what writes nothing (exports); renames, eyes, colours, the
   * configuration choice and the parameters editor are left out.
   */
  readOnly?: boolean;
  /** The rollback marker is fixed (a feature panel is open): the menus leave out Roll Back to Here and Roll to End. */
  markerLocked?: boolean;
}

/** The standard planes in the colours the viewport draws them in, by their normals: XY blue (Z), XZ green (Y), YZ red (X). */
const STANDARD_ROWS: { name: StandardPlane; label: string; color: string }[] = [
  { name: 'xy', label: 'XY Plane', color: T.accentBright },
  { name: 'xz', label: 'XZ Plane', color: H.green },
  { name: 'yz', label: 'YZ Plane', color: H.red },
];

/** The standard axes (X red, Y green, Z blue, as the viewport draws them when picked) and the origin point. */
const DATUM_ROWS: { name: StandardDatum; label: string; color: string }[] = [
  { name: 'x', label: 'X Axis', color: H.red },
  { name: 'y', label: 'Y Axis', color: H.green },
  { name: 'z', label: 'Z Axis', color: T.accentBright },
  { name: 'origin', label: 'Origin Point', color: T.textMuted },
];

/** A body row's menu: the body, and the row of the feature that made it. */
interface BodyMenu {
  /** The part the body is listed under. */
  part: string;
  body: BrowserBody;
  /** The bodies the menu acts on: every selected body of the part when the clicked one is selected, else it alone. */
  keys: number[];
  source: FeatureRow | undefined;
  x: number;
  y: number;
}

export function BrowserTree(props: BrowserTreeProps) {
  const open = useTreeOpen();
  const defaultColor = DEFAULT_BODY_COLORS[useAppSettings().display.bodyColor];
  const toggle = toggleNode;
  const [menu, setMenu] = useState<{ feature: string; entries: MenuEntry[]; x: number; y: number } | null>(null);
  const [bodyMenu, setBodyMenu] = useState<BodyMenu | null>(null);
  /** The body row clicked last without Shift: where a Shift-click's range starts. */
  const [bodyAnchor, setBodyAnchor] = useState<string | null>(null);
  /** The body whose name is being edited in its row. */
  const [renamingBody, setRenamingBody] = useState<string | null>(null);
  const [importMenu, setImportMenu] = useState<{
    part: string;
    feature: FeatureRow;
    keys: number[];
    x: number;
    y: number;
  } | null>(null);
  /** A part's, assembly's, library entry's or folder's menu: new folder, moves, and a folder's rename and removal. */
  const [folderMenu, setFolderMenu] = useState<{ thing: TreeThing; x: number; y: number } | null>(null);
  /** The folder, part or assembly whose name is being edited in its row. */
  const [renamingRow, setRenamingRow] = useState<string | null>(null);
  /** The row a drop would land on, and how. */
  const [dropAt, setDropAt] = useState<{ key: string; zone: 'into' | 'before' } | null>(null);
  /** The row being dragged. */
  const [dragged, setDragged] = useState<TreeThing | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useKeptInWindow(menuRef, menu ?? bodyMenu ?? importMenu ?? folderMenu);

  const anyMenu = menu !== null || bodyMenu !== null || importMenu !== null || folderMenu !== null;
  const closeMenus = () => {
    setMenu(null);
    setBodyMenu(null);
    setImportMenu(null);
    setFolderMenu(null);
  };
  // A press outside the open menu, or Escape, closes it.
  useEffect(() => {
    if (!anyMenu) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) closeMenus();
    };
    const key = (e: KeyboardEvent) => closeOnEscape(e, closeMenus);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', key);
    };
  }, [anyMenu]);

  /** The end of an in-place rename of a sketch or construction row. */
  const renamed = (row: FeatureRow, name: string | null) => {
    props.onRenamingChange(null);
    if (name !== null && name.trim() !== '' && name.trim() !== row.name) props.onRenameFeature(row.id, name.trim());
  };
  const sketchesOf = (rows: FeatureRow[]): FeatureRow[] =>
    rows.flatMap((r) => [...(r.type === 'core.sketch' ? [r] : []), ...sketchesOf(r.children)]);
  const constructionOf = (rows: FeatureRow[]): FeatureRow[] =>
    rows.flatMap((r) => [...(CONSTRUCTION_TYPES.has(r.type) ? [r] : []), ...constructionOf(r.children)]);
  // The entries a body's menu has for the feature that made it.
  // A menu on several bodies acts on them all; what is one body's own (its name, its feature) is left out.
  const single = (bodyMenu?.keys.length ?? 0) <= 1;
  const sourceMenu = bodyMenu?.source && single ? bodyFeatureMenu(bodyMenu.source) : null;
  const readOnly = props.readOnly === true;
  /** A feature row's menu, as far as the document allows; none when it would be empty. */
  const openMenu = (feature: string, entries: MenuEntry[], e: React.MouseEvent) => {
    const allowed = allowedEntries(entries, { readOnly, markerLocked: props.markerLocked === true });
    if (allowed.length > 0) setMenu({ feature, entries: allowed, x: e.clientX, y: e.clientY });
  };
  const sourceAction = (action: FeatureAction) => {
    const feature = bodyMenu?.source?.id;
    closeMenus();
    if (feature) props.onFeatureAction(action, feature);
  };

  const tree = folderTree(props.folders ?? []);
  const filing = !readOnly && props.onFolderCommand !== undefined;
  const partsById = new Map(props.parts.map((p) => [p.id, p]));
  const assembliesById = new Map(props.assemblies.map((a) => [a.id, a]));
  const libraryById = new Map((props.library ?? []).map((e) => [e.id, e]));
  const known = (id: string) => partsById.has(id) || assembliesById.has(id) || libraryById.has(id);

  /** Where a drop on a row lands: before a folder from the top edge of its row, otherwise into it. */
  const dropTargetOf = (thing: TreeThing | 'top', e: React.DragEvent): DropTarget => {
    if (thing === 'top') return { top: true };
    if ('item' in thing) return thing;
    const box = e.currentTarget.getBoundingClientRect();
    const before = dragged !== null && 'folder' in dragged && e.clientY - box.top < box.height * 0.3;
    return { folder: thing.folder, zone: before ? 'before' : 'into' };
  };
  const endDrag = () => {
    setDragged(null);
    setDropAt(null);
  };
  /** A row's drag, drop and menu hooks; none in a read-only document. */
  const hooksFor = (thing: TreeThing | 'top'): TreeRowHooks => {
    if (!filing) return {};
    const key = thing === 'top' ? 'top' : 'item' in thing ? thing.item : thing.folder;
    if (thing !== 'top' && renamingRow === key) {
      const current = 'folder' in thing ? tree.byId.get(thing.folder)?.name : nameOfItem(thing.item);
      return {
        rename: (name) => {
          setRenamingRow(null);
          const next = name?.trim() ?? '';
          if (next === '' || next === current) return;
          if ('folder' in thing) props.onFolderCommand?.({ type: 'renameFolder', folder: thing.folder, name: next });
          else props.onRenameItem?.(thing.item, next);
        },
      };
    }
    return {
      rowProps: {
        ...(thing === 'top'
          ? {}
          : {
              draggable: true,
              onDragStart: (e: React.DragEvent) => {
                e.stopPropagation();
                setDragged(thing);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', key);
              },
              onDragEnd: endDrag,
            }),
        onDragOver: (e: React.DragEvent) => {
          if (!dragged) return;
          e.stopPropagation();
          const target = dropTargetOf(thing, e);
          if (!dropCommand(tree, dragged, target)) {
            if (dropAt?.key === key) setDropAt(null);
            return;
          }
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const zone = 'zone' in target ? target.zone : 'item' in target ? 'before' : 'into';
          if (dropAt?.key !== key || dropAt.zone !== zone) setDropAt({ key, zone });
        },
        onDragLeave: (e: React.DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropAt((d) => (d?.key === key ? null : d));
        },
        onDrop: (e: React.DragEvent) => {
          const from = dragged;
          if (!from) return;
          e.preventDefault();
          e.stopPropagation();
          const command = dropCommand(tree, from, dropTargetOf(thing, e));
          endDrag();
          if (command) props.onFolderCommand?.(command);
        },
      },
      dropHint: dropAt?.key === key ? dropAt.zone : null,
      ...(thing === 'top'
        ? {}
        : {
            onContextMenu: (e: React.MouseEvent) => {
              e.preventDefault();
              closeMenus();
              setFolderMenu({ thing, x: e.clientX, y: e.clientY });
            },
          }),
    };
  };

  const nameOfItem = (id: string) => partsById.get(id)?.name ?? assembliesById.get(id)?.name;

  /** Every part a folder holds, in it or in its folders. */
  const partsWithin = (folder: string, seen = new Set<string>()): string[] => {
    if (seen.has(folder)) return [];
    seen.add(folder);
    const own = (tree.byId.get(folder)?.members ?? []).filter((m) => partsById.has(m));
    return [...own, ...(tree.children.get(folder) ?? []).flatMap((f) => partsWithin(f, seen))];
  };

  /** The eye of a part's or folder's row over `parts`: hidden when all are, and a click shows all or hides all. */
  const eyeOver = (parts: string[], name: string) => {
    if (readOnly || !props.onSetPartsVisible || parts.length === 0) return {};
    const hidden = parts.every((p) => props.partHidden?.(p) ?? false);
    return {
      eye: {
        hidden,
        onClick: () => props.onSetPartsVisible?.(parts, hidden),
        ariaLabel: hidden ? `Show ${name}` : `Hide ${name}`,
      },
    };
  };

  /** Adds a folder and starts editing its name, with the folder it stands in open. */
  const newFolder = (parent: string | null, members: string[]) => {
    const id = props.onNewFolder?.(parent, members);
    if (!id) return;
    if (parent !== null && !open(parent)) toggle(parent);
    setRenamingRow(id);
  };

  const renderItem = (id: string, depth: number): React.ReactNode => {
    const part = partsById.get(id);
    if (part) return renderPart(part, depth);
    const row = hooksFor({ item: id });
    if (assembliesById.has(id) && props.renderAssembly)
      return <Fragment key={id}>{props.renderAssembly(id, depth, row)}</Fragment>;
    const assembly = assembliesById.get(id);
    const entry = libraryById.get(id);
    const name = assembly?.name ?? entry?.name ?? id;
    return (
      <div
        key={id}
        style={{ ...styles.originItem, paddingLeft: rowIndent(depth), ...dropHintStyle(row.dropHint) }}
        onContextMenu={row.onContextMenu}
        {...row.rowProps}
      >
        {assembly ? <Layers size={12} color={H.indigo} /> : <Puzzle size={12} color={H.indigo} />}
        <span style={{ ...styles.originLabel, fontSize: 12, color: T.textSecondary, fontWeight: 500 }}>{name}</span>
      </div>
    );
  };

  const renderFolder = (id: string, depth: number, seen: ReadonlySet<string>): React.ReactNode => {
    const folder = tree.byId.get(id);
    if (!folder || seen.has(id)) return null;
    const inside = new Set(seen).add(id);
    const folders = tree.children.get(id) ?? [];
    const members = folder.members.filter(known);
    return (
      <TreeNode
        key={id}
        label={folder.name}
        icon={<Folder size={13} color={H.ochre} />}
        expanded={open(id)}
        onToggle={() => toggle(id)}
        depth={depth}
        count={folders.length + members.length}
        row={hooksFor({ folder: id })}
        {...eyeOver(partsWithin(id), folder.name)}
      >
        {folders.map((f) => renderFolder(f, depth + 1, inside))}
        {members.map((m) => renderItem(m, depth + 1))}
      </TreeNode>
    );
  };

  /** The top level: the folders, then the assemblies and parts no folder holds. */
  const renderTop = () => (
    <>
      {tree.top.map((f) => renderFolder(f, 1, new Set()))}
      {props.assemblies.filter((a) => !tree.folderOf.has(a.id)).map((a) => renderItem(a.id, 1))}
      {props.parts.filter((p) => !tree.folderOf.has(p.id)).map((p) => renderItem(p.id, 1))}
    </>
  );

  /** A thing's menu: a new folder holding it (or in it), moves, and a folder's rename and removal. */
  const renderFolderMenu = (m: { thing: TreeThing; x: number; y: number }) => {
    const { thing } = m;
    const at =
      'folder' in thing ? (tree.byId.get(thing.folder)?.parent ?? null) : (tree.folderOf.get(thing.item) ?? null);
    const run = (command: FolderCommand) => {
      closeMenus();
      props.onFolderCommand?.(command);
    };
    const targets = moveTargets(tree, thing);
    // The parts the BOM entries set: the part itself, or every part inside the folder.
    const bomParts = 'item' in thing ? (partsById.has(thing.item) ? [thing.item] : []) : partsWithin(thing.folder);
    const bomNow = 'item' in thing && bomParts.length === 1 ? (props.bomOf?.(thing.item) ?? 'normal') : null;
    return (
      <div ref={menuRef} style={{ ...styles.contextMenu, left: m.x, top: m.y }}>
        {('folder' in thing || nameOfItem(thing.item) !== undefined) && (
          <MenuButton
            icon={<Type size={14} />}
            label="Rename"
            onClick={() => {
              closeMenus();
              setRenamingRow('folder' in thing ? thing.folder : thing.item);
            }}
          />
        )}
        {props.onNewFolder && (
          <MenuButton
            icon={<FolderPlus size={14} />}
            label={'folder' in thing ? 'New folder inside' : 'New folder'}
            onClick={() => {
              closeMenus();
              if ('folder' in thing) newFolder(thing.folder, []);
              else newFolder(at, [thing.item]);
            }}
          />
        )}
        {'folder' in thing && props.onNewPart && (
          <MenuButton
            icon={<Plus size={14} />}
            label="New part here"
            onClick={() => {
              closeMenus();
              if (!open(thing.folder)) toggle(thing.folder);
              props.onNewPart?.(thing.folder);
            }}
          />
        )}
        {at !== null && (
          <MenuButton
            icon={<FolderOutput size={14} />}
            label="Move to top level"
            onClick={() => run(moveCommand(thing, null))}
          />
        )}
        {targets.length > 0 && (
          <>
            <div style={styles.contextDivider} />
            <div style={styles.colorLabel}>Move to</div>
            <div style={styles.menuScroll}>
              {targets.map(({ folder, level }) => (
                <MenuButton
                  key={folder.id}
                  icon={<FolderInput size={14} />}
                  label={`${EM_SPACE.repeat(level)}${folder.name}`}
                  onClick={() => run(moveCommand(thing, folder.id))}
                />
              ))}
            </div>
          </>
        )}
        {props.onSetBom && bomParts.length > 0 && (
          <>
            <div style={styles.contextDivider} />
            <div style={styles.colorLabel}>{'folder' in thing ? 'Mark contents as' : 'BOM'}</div>
            {BOM_KINDS.map(({ kind, label }) => (
              <MenuButton
                key={kind}
                icon={'item' in thing && bomNow === kind ? <Check size={14} /> : (BOM_MARKS[kind]?.icon ?? <span />)}
                label={label}
                onClick={() => {
                  closeMenus();
                  props.onSetBom?.(bomParts, kind);
                }}
              />
            ))}
          </>
        )}
        {'item' in thing && props.onDeleteItem && nameOfItem(thing.item) !== undefined && (
          <>
            <div style={styles.contextDivider} />
            <MenuButton
              icon={<Trash2 size={14} />}
              label={thing.item.startsWith('asm_') ? 'Delete assembly' : 'Delete part'}
              danger
              onClick={() => {
                closeMenus();
                props.onDeleteItem?.(thing.item);
              }}
            />
          </>
        )}
        {'folder' in thing && (
          <>
            <div style={styles.contextDivider} />
            <MenuButton
              icon={<Trash2 size={14} />}
              label="Delete folder"
              danger
              onClick={() => run({ type: 'removeFolder', folder: thing.folder })}
            />
          </>
        )}
      </div>
    );
  };

  const renderPart = (part: BrowserTreeProps['parts'][number], depth: number) => {
    const sketches = sketchesOf(part.features);
    const construction = constructionOf(part.features);
    const components = componentsOf(part.features);
    const originShown = props.originShown(part.id);
    const shownBodies = part.bodies.filter((b) => b.key >= 0);
    const allBodiesHidden = shownBodies.length > 0 && shownBodies.every((b) => !b.visible);
    const mark = BOM_MARKS[props.bomOf?.(part.id) ?? 'normal'];
    return (
      <TreeNode
        key={part.id}
        label={part.name}
        icon={<Box size={13} color={H.tangerine} />}
        expanded={open(part.id)}
        onToggle={() => toggle(part.id)}
        depth={depth}
        row={hooksFor({ item: part.id })}
        {...(mark ? { mark } : {})}
        {...eyeOver([part.id], part.name)}
        {...(props.onOpenPart && props.openedPart !== part.id
          ? {
              trailingAction: {
                icon: <ExternalLink size={11} color={T.textTertiary} />,
                onClick: () => props.onOpenPart?.(part.id),
                ariaLabel: `Open ${part.name} on its own`,
              },
            }
          : {})}
        {...(props.onActivatePart
          ? {
              radio: {
                on: props.activePart === part.id && props.designActive !== true,
                onClick: () => props.onActivatePart?.(part.id),
                ariaLabel: `Make ${part.name} active`,
              },
            }
          : {})}
      >
        {part.configuration && (
          <div style={{ ...styles.paramRow, paddingLeft: rowIndent(depth + 1) }}>
            <span style={styles.paramName}>Configuration</span>
            <select
              aria-label={`${part.name} configuration`}
              value={part.configuration.active ?? ''}
              onChange={(e) => props.onSetConfiguration(part.id, e.target.value)}
              disabled={readOnly}
              style={styles.configSelect}
            >
              {part.configuration.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          </div>
        )}
        <TreeNode
          label="Origin"
          icon={<Crosshair size={12} color={T.textMuted} />}
          expanded={open(`${part.id}/origin`)}
          onToggle={() => toggle(`${part.id}/origin`)}
          depth={depth + 1}
          {...(readOnly
            ? {}
            : {
                trailingAction: {
                  icon:
                    originShown.size > 0 ? <Eye size={11} strokeWidth={1.5} /> : <EyeOff size={11} strokeWidth={1.5} />,
                  onClick: () => props.onSetOriginShown(part.id, ORIGIN_ITEMS, originShown.size === 0),
                  ariaLabel: originShown.size > 0 ? 'Hide origin' : 'Show origin',
                },
              })}
        >
          {STANDARD_ROWS.map((p) => (
            <OriginRow
              key={p.name}
              label={p.label}
              color={p.color}
              depth={depth + 2}
              plane
              selected={props.selectedStandard.has(p.name)}
              onClick={(additive) => props.onSelectStandard(p.name, additive)}
              {...(readOnly
                ? {}
                : {
                    shown: originShown.has(p.name),
                    onToggleShown: () => props.onSetOriginShown(part.id, [p.name], !originShown.has(p.name)),
                  })}
            />
          ))}
          {DATUM_ROWS.map((p) => (
            <OriginRow
              key={p.name}
              label={p.label}
              color={p.color}
              depth={depth + 2}
              selected={props.selectedDatums.has(p.name)}
              onClick={(additive) => props.onSelectDatum(p.name, additive)}
              {...(readOnly
                ? {}
                : {
                    shown: originShown.has(p.name),
                    onToggleShown: () => props.onSetOriginShown(part.id, [p.name], !originShown.has(p.name)),
                  })}
            />
          ))}
        </TreeNode>
        <TreeNode
          label="Sketches"
          icon={<PenLine size={12} color={H.azure} />}
          expanded={open(`${part.id}/sketches`)}
          onToggle={() => toggle(`${part.id}/sketches`)}
          depth={depth + 1}
          count={sketches.length}
        >
          {sketches.length === 0 && (
            <span style={{ ...styles.emptyText, paddingLeft: rowIndent(depth + 2) + 6 }}>No sketches</span>
          )}
          {sketches.map((row) => (
            <FeatureRowView
              key={row.id}
              row={row}
              depth={depth + 2}
              pastRollback={false}
              selected={props.selectedFeatures.has(row.id)}
              renaming={props.renaming === row.id}
              onClick={(additive) => props.onSelectFeature(row.id, additive)}
              onDoubleClick={() => {
                if (!readOnly) props.onFeatureAction('editSketch', row.id);
              }}
              onRename={(name) => renamed(row, name)}
              {...(readOnly
                ? {}
                : {
                    eye: {
                      hidden: row.hidden,
                      onToggle: () => props.onToggleFeatureVisible(row.id, row.hidden),
                    },
                  })}
              onContextMenu={(e) => {
                e.preventDefault();
                props.onMenuSelect({ feature: row.id });
                const index = part.features.findIndex((f) => f.id === row.id);
                openMenu(row.id, featureMenu(row, index, part.features.length, part.rollbackIndex), e);
              }}
            />
          ))}
        </TreeNode>
        {construction.length > 0 && (
          <TreeNode
            label="Construction"
            icon={<SquareDashed size={12} color={H.blue} />}
            expanded={open(`${part.id}/construction`)}
            onToggle={() => toggle(`${part.id}/construction`)}
            depth={depth + 1}
            count={construction.length}
          >
            {construction.map((row) => (
              <FeatureRowView
                key={row.id}
                row={row}
                depth={depth + 2}
                pastRollback={false}
                selected={props.selectedFeatures.has(row.id)}
                renaming={props.renaming === row.id}
                onClick={(additive) => props.onSelectFeature(row.id, additive)}
                onDoubleClick={() => {
                  if (!readOnly) props.onFeatureAction('editFeature', row.id);
                }}
                onRename={(name) => renamed(row, name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  props.onMenuSelect({ feature: row.id });
                  const index = part.features.findIndex((f) => f.id === row.id);
                  openMenu(row.id, featureMenu(row, index, part.features.length, part.rollbackIndex), e);
                }}
                {...(readOnly
                  ? {}
                  : {
                      eye: {
                        hidden: row.hidden,
                        onToggle: () => props.onToggleFeatureVisible(row.id, row.hidden),
                      },
                    })}
              />
            ))}
          </TreeNode>
        )}
        <TreeNode
          label="Components"
          icon={<Puzzle size={12} color={H.indigo} />}
          expanded={open(`${part.id}/components`)}
          onToggle={() => toggle(`${part.id}/components`)}
          depth={depth + 1}
          count={components.length}
        >
          {components.length === 0 && (
            <span style={{ ...styles.emptyText, paddingLeft: rowIndent(depth + 2) + 6 }}>No components</span>
          )}
          {components.map((row) => {
            const keys = part.bodies.filter((b) => b.feature === row.id).flatMap(keysOf);
            const hidden =
              row.hidden || (keys.length > 0 && part.bodies.every((b) => b.feature !== row.id || !b.visible));
            return (
              <FeatureRowView
                key={row.id}
                row={row}
                depth={depth + 2}
                pastRollback={false}
                selected={props.selectedFeatures.has(row.id)}
                renaming={props.renaming === row.id}
                onClick={(additive) => props.onSelectFeature(row.id, additive)}
                onDoubleClick={() => {
                  if (!readOnly) props.onFeatureAction(row.component ? 'editComponent' : 'editFeature', row.id);
                }}
                onRename={(name) => renamed(row, name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  props.onMenuSelect({ feature: row.id });
                  const index = part.features.findIndex((f) => f.id === row.id);
                  openMenu(row.id, featureMenu(row, index, part.features.length, part.rollbackIndex), e);
                }}
                // A component's eye shows or hides the bodies it made, as their own eyes do.
                {...(readOnly
                  ? {}
                  : {
                      eye: {
                        hidden,
                        onToggle: () =>
                          row.hidden
                            ? props.onToggleFeatureVisible(row.id, true)
                            : props.onBodyAction(part.id, keys, { kind: 'visible', visible: hidden }),
                      },
                    })}
              />
            );
          })}
        </TreeNode>
        {(part.jointOrigins ?? []).length > 0 && (
          <TreeNode
            label="Joint origins"
            icon={<Crosshair size={12} color={H.indigo} />}
            expanded={open(`${part.id}/origins`)}
            onToggle={() => toggle(`${part.id}/origins`)}
            depth={depth + 1}
            count={(part.jointOrigins ?? []).length}
          >
            {(part.jointOrigins ?? []).map((o) => (
              <div key={o.id} style={{ position: 'relative' }}>
                <button
                  type="button"
                  style={{ ...styles.treeNodeBtn, paddingLeft: rowIndent(depth + 2) + 6, paddingRight: 30 }}
                  title={readOnly ? o.name : 'Double-click to edit'}
                  onDoubleClick={() => {
                    if (!readOnly) props.onJointOrigin?.(part.id, o.id, 'edit');
                  }}
                >
                  <span style={{ display: 'inline-flex' }}>
                    <Crosshair size={11} color={H.indigo} />
                  </span>
                  <span style={styles.treeNodeLabel}>{o.name}</span>
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    style={styles.trailingActionBtn}
                    onClick={() => props.onJointOrigin?.(part.id, o.id, 'delete')}
                    aria-label={`Delete ${o.name}`}
                    title={`Delete ${o.name}`}
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
            ))}
          </TreeNode>
        )}
        <TreeNode
          label="Bodies"
          icon={<Box size={12} color={H.tangerine} />}
          expanded={open(`${part.id}/bodies`)}
          onToggle={() => toggle(`${part.id}/bodies`)}
          depth={depth + 1}
          count={part.bodies.length}
          {...(readOnly || shownBodies.length === 0
            ? {}
            : {
                trailingAction: {
                  icon: allBodiesHidden ? <EyeOff size={11} strokeWidth={1.5} /> : <Eye size={11} strokeWidth={1.5} />,
                  onClick: () =>
                    props.onBodyAction(
                      part.id,
                      shownBodies.map((b) => b.key),
                      { kind: 'visible', visible: allBodiesHidden },
                    ),
                  ariaLabel: allBodiesHidden ? `Show the bodies of ${part.name}` : `Hide the bodies of ${part.name}`,
                },
              })}
        >
          {part.bodies.length === 0 && (
            <span style={{ ...styles.emptyText, paddingLeft: rowIndent(depth + 2) + 6 }}>No bodies</span>
          )}
          {bodyGroups(part.features, part.bodies).map((g) => {
            const bodyRow = (b: BrowserBody, rowDepth: number) => (
              <BodyRowView
                key={b.id}
                body={b}
                defaultIcon={defaultColor.icon}
                depth={rowDepth}
                selected={b.key >= 0 && props.selectedKeys.has(b.key)}
                onClick={(mods) => {
                  if (b.key < 0) return;
                  // Rows by identity: a preview's rebuild gives every body a new key.
                  const rows = bodyGroups(part.features, part.bodies)
                    .flatMap((g) => ('body' in g ? [g.body] : g.bodies))
                    .filter((r) => r.key >= 0);
                  const click = bodyRowsClick(rows, bodyAnchor, b, mods);
                  setBodyAnchor(click.anchor);
                  if (click.range && props.onSelectBodies) props.onSelectBodies(click.range);
                  else props.onSelectBody(b.key, mods.shift || mods.toggle);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  if (b.key < 0) return;
                  // A row in the selection keeps it, and the menu acts on all of it; another row becomes the selection.
                  const partKeys = part.bodies.flatMap(keysOf);
                  const on = contextBodies(props.selectedKeys, partKeys, b.key);
                  if (!on.keep) props.onMenuSelect({ key: b.key });
                  // Everything a body's menu offers writes to the document.
                  if (!readOnly)
                    setBodyMenu({
                      part: part.id,
                      body: b,
                      keys: on.keys,
                      source: rowOf(part.features, b.feature),
                      x: e.clientX,
                      y: e.clientY,
                    });
                }}
                {...(readOnly
                  ? {}
                  : {
                      onToggleVisible: () =>
                        props.onBodyAction(part.id, keysOf(b), { kind: 'visible', visible: !b.visible }),
                    })}
                renaming={renamingBody === b.id}
                onStartRename={() => {
                  if (b.key >= 0 && !readOnly) setRenamingBody(b.id);
                }}
                onRename={(name) => {
                  setRenamingBody(null);
                  if (name !== null && name.trim() !== b.name)
                    props.onBodyAction(part.id, keysOf(b), { kind: 'rename', name: name.trim() });
                }}
              />
            );
            if ('body' in g) return bodyRow(g.body, depth + 2);
            const id = `import:${g.feature.id}`;
            const keys = g.bodies.flatMap(keysOf);
            const allHidden = g.bodies.every((b) => !b.visible);
            const members = g.bodies.map((b) => bodyRow(b, depth + 3));
            return (
              <div key={id}>
                <TreeNode
                  label={g.feature.name}
                  icon={<Box size={12} color={H.tangerine} />}
                  expanded={open(id)}
                  onToggle={() => toggle(id)}
                  depth={depth + 2}
                  count={keys.length}
                  {...(readOnly
                    ? {}
                    : {
                        trailingAction: {
                          icon: allHidden ? (
                            <EyeOff size={11} strokeWidth={1.5} />
                          ) : (
                            <Eye size={11} strokeWidth={1.5} />
                          ),
                          onClick: () => props.onBodyAction(part.id, keys, { kind: 'visible', visible: allHidden }),
                          ariaLabel: allHidden ? 'Show all bodies' : 'Hide all bodies',
                        },
                      })}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!readOnly)
                      setImportMenu({ part: part.id, feature: g.feature, keys, x: e.clientX, y: e.clientY });
                  }}
                >
                  {members}
                </TreeNode>
              </div>
            );
          })}
        </TreeNode>
      </TreeNode>
    );
  };

  return (
    <div style={styles.root}>
      <div style={styles.header}>
        <Layers size={12} style={{ color: T.textMuted }} />
        <span style={styles.headerTitle}>Browser</span>
        <span style={styles.headerActions}>
          <HeaderButton label="Expand all" onClick={() => setAllOpen(true)}>
            <ChevronsUpDown size={12} color={T.textTertiary} />
          </HeaderButton>
          <HeaderButton label="Collapse all" onClick={() => setAllOpen(false)}>
            <ChevronsDownUp size={12} color={T.textTertiary} />
          </HeaderButton>
          {props.onNewPart && (
            <HeaderButton label="New part" onClick={() => props.onNewPart?.()}>
              <Plus size={12} color={T.textTertiary} />
            </HeaderButton>
          )}
          {filing && props.onNewFolder && (
            <HeaderButton label="New folder" onClick={() => newFolder(null, [])}>
              <FolderPlus size={12} color={T.textTertiary} />
            </HeaderButton>
          )}
        </span>
      </div>
      <div
        style={styles.content}
        {...(filing
          ? {
              onDragOver: (e: React.DragEvent) => {
                if (e.target !== e.currentTarget || !dragged) return;
                if (dropCommand(tree, dragged, { end: true })) e.preventDefault();
              },
              onDrop: (e: React.DragEvent) => {
                if (e.target !== e.currentTarget || !dragged) return;
                e.preventDefault();
                const command = dropCommand(tree, dragged, { end: true });
                endDrag();
                if (command) props.onFolderCommand?.(command);
              },
            }
          : {})}
      >
        <TreeNode
          label={props.documentName}
          icon={<FileBox size={13} color={T.textMuted} />}
          expanded={open(DOCUMENT_NODE)}
          onToggle={() => toggle(DOCUMENT_NODE)}
          depth={0}
          bold
          row={hooksFor('top')}
          {...(props.onActivatePart && props.designActive !== undefined
            ? {
                radio: {
                  on: props.designActive,
                  onClick: () => props.onActivatePart?.(null),
                  ariaLabel: 'Show the whole design',
                },
              }
            : {})}
        >
          <TreeNode
            label="Parameters"
            icon={<Ruler size={12} color={H.magenta} />}
            expanded={open('parameters')}
            onToggle={() => toggle('parameters')}
            depth={1}
            count={props.parameters.length}
            {...(readOnly
              ? {}
              : {
                  trailingAction: {
                    icon: <Settings size={11} color={T.textTertiary} />,
                    onClick: props.onEditParameters,
                    ariaLabel: 'Edit parameters',
                  },
                })}
          >
            {props.parameters.length === 0 && (
              <span style={{ ...styles.emptyText, paddingLeft: rowIndent(2) }}>No parameters</span>
            )}
            {props.parameters.map((p) => (
              <div
                key={p.id}
                style={{ ...styles.paramRow, paddingLeft: rowIndent(2) + 6 }}
                onDoubleClick={readOnly ? undefined : props.onEditParameters}
                title={
                  p.configured !== null
                    ? `${p.name} = ${p.value} (configuration ${p.configured}; own value ${p.text})`
                    : `${p.name} = ${p.text}`
                }
              >
                <span style={styles.paramName}>{p.name}</span>
                <span style={styles.paramValue}>{p.value}</span>
                {p.configured !== null && (
                  <span style={styles.paramConfigured} aria-label={`Set by configuration ${p.configured}`}>
                    {p.configured}
                  </span>
                )}
              </div>
            ))}
          </TreeNode>
          {renderTop()}
        </TreeNode>
      </div>
      {importMenu && (
        <div ref={menuRef} style={{ ...styles.contextMenu, left: importMenu.x, top: importMenu.y }}>
          <MenuButton
            icon={<Move size={14} />}
            label="Move all"
            onClick={() => {
              closeMenus();
              props.onBodyAction(importMenu.part, importMenu.keys, { kind: 'move' });
            }}
          />
          <MenuButton
            icon={<Crosshair size={14} />}
            label="Move to origin"
            onClick={() => {
              closeMenus();
              props.onBodyAction(importMenu.part, importMenu.keys, { kind: 'place', to: 'origin' });
            }}
          />
          <MenuButton
            icon={<ArrowDownToLine size={14} />}
            label="Drop on XY plane"
            onClick={() => {
              closeMenus();
              props.onBodyAction(importMenu.part, importMenu.keys, { kind: 'place', to: 'xy' });
            }}
          />
          <div style={styles.contextDivider} />
          <MenuButton
            icon={<Trash2 size={14} />}
            label="Delete"
            danger
            onClick={() => {
              closeMenus();
              props.onFeatureAction('delete', importMenu.feature.id);
            }}
          />
        </div>
      )}
      {bodyMenu && (
        <div ref={menuRef} style={{ ...styles.contextMenu, left: bodyMenu.x, top: bodyMenu.y }}>
          {single && (
            <MenuButton
              icon={<Type size={14} />}
              label="Rename"
              onClick={() => {
                setBodyMenu(null);
                setRenamingBody(bodyMenu.body.id);
              }}
            />
          )}
          <MenuButton
            icon={bodyMenu.body.visible ? <EyeOff size={14} /> : <Eye size={14} />}
            label={bodyMenu.body.visible ? 'Hide' : 'Show'}
            onClick={() => {
              setBodyMenu(null);
              props.onBodyAction(bodyMenu.part, bodyMenu.keys, {
                kind: 'visible',
                visible: !bodyMenu.body.visible,
              });
            }}
          />
          <div style={styles.colorLabel}>Color</div>
          <div style={styles.colorGrid} role="group" aria-label="Body color">
            {BODY_COLOR_SWATCHES.map((c) => (
              <button
                key={c.color}
                type="button"
                title={c.name}
                aria-label={c.name}
                style={{
                  ...styles.swatch,
                  background: c.color,
                  outline: bodyMenu.body.color === c.color ? `2px solid ${T.accent}` : 'none',
                }}
                onClick={() => {
                  setBodyMenu(null);
                  props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'color', color: c.color });
                }}
              />
            ))}
          </div>
          <div style={styles.colorActions}>
            <button
              type="button"
              style={styles.colorTextBtn}
              onClick={() => {
                setBodyMenu(null);
                props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'color', color: null });
              }}
            >
              Default
            </button>
            <label style={styles.colorTextBtn} title="Custom color">
              Custom…
              <CustomColour
                initial={bodyMenu.body.color ?? `#${defaultColor.scene.toString(16).padStart(6, '0')}`}
                onPick={(color) => {
                  setBodyMenu(null);
                  props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'color', color });
                }}
              />
            </label>
          </div>
          <div style={styles.contextDivider} />
          {sourceMenu?.edit.map((entry) => (
            <MenuButton
              key={entry.action}
              icon={MENU_ICONS[entry.action]}
              label={entry.label}
              onClick={() => sourceAction(entry.action)}
            />
          ))}
          <MenuButton
            icon={<Move size={14} />}
            label="Move"
            onClick={() => {
              setBodyMenu(null);
              props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'move' });
            }}
          />
          <MenuButton
            icon={<Copy size={14} />}
            label="Duplicate"
            onClick={() => {
              setBodyMenu(null);
              props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'duplicate' });
            }}
          />
          {single && bodyMenu.source?.type === 'core.import' && (
            <>
              <MenuButton
                icon={<Crosshair size={14} />}
                label="Move to origin"
                onClick={() => {
                  setBodyMenu(null);
                  props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'place', to: 'origin' });
                }}
              />
              <MenuButton
                icon={<ArrowDownToLine size={14} />}
                label="Drop on XY plane"
                onClick={() => {
                  setBodyMenu(null);
                  props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'place', to: 'xy' });
                }}
              />
            </>
          )}
          <div style={styles.contextDivider} />
          {sourceMenu?.state
            .filter((entry) => !entry.danger)
            .map((entry) => (
              <MenuButton
                key={entry.action}
                icon={MENU_ICONS[entry.action]}
                label={entry.label}
                onClick={() => sourceAction(entry.action)}
              />
            ))}
          <MenuButton
            icon={<Trash2 size={14} />}
            label="Remove Body"
            danger
            onClick={() => {
              setBodyMenu(null);
              props.onBodyAction(bodyMenu.part, bodyMenu.keys, { kind: 'remove' });
            }}
          />
          {sourceMenu?.state
            .filter((entry) => entry.danger)
            .map((entry) => (
              <MenuButton
                key={entry.action}
                icon={MENU_ICONS[entry.action]}
                label={entry.label}
                danger
                onClick={() => sourceAction(entry.action)}
              />
            ))}
        </div>
      )}
      {folderMenu && renderFolderMenu(folderMenu)}
      {menu && (
        <ContextMenu
          ref={menuRef}
          x={menu.x}
          y={menu.y}
          entries={menu.entries}
          onAction={(action) => {
            setMenu(null);
            if (action === 'rename') props.onRenamingChange(menu.feature);
            else props.onFeatureAction(action, menu.feature);
          }}
        />
      )}
    </div>
  );
}

/** The marks of parts not made: bought ones, and ones there only for fit. */
const BOM_MARKS: Partial<Record<BomKind, { icon: React.ReactNode; label: string }>> = {
  purchased: { icon: <ShoppingCart size={11} color={H.tealDeep} />, label: 'Purchased' },
  reference: { icon: <CircleDashed size={11} color={H.slateLight} />, label: 'Reference' },
};

/**
 * The left padding of a row at `depth`: the document's row at 8 px, the rows
 * under it from 10 px, 14 px a level.
 */
export function rowIndent(depth: number): number {
  return depth === 0 ? 8 : 10 + (depth - 1) * 14;
}

/** Indents a nested folder's name in a menu. */
const EM_SPACE = String.fromCharCode(0x2003);

/** How a row shows that a drop would land in it, or before it. */
export function dropHintStyle(hint: 'into' | 'before' | null | undefined): React.CSSProperties {
  if (hint === 'into') return { background: T.accentSoft, boxShadow: `inset 0 0 0 1px ${T.accentBright}` };
  if (hint === 'before') return { boxShadow: `inset 0 2px 0 ${T.accentBright}` };
  return {};
}

/** A small icon button of the browser's header. */
function HeaderButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      style={styles.headerActionBtn}
      onClick={onClick}
      aria-label={label}
      title={label}
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = T.surface4;
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
      }}
    >
      {children}
    </button>
  );
}

export function TreeNode({
  label,
  icon,
  expanded,
  onToggle,
  depth,
  count,
  bold,
  children,
  trailingAction,
  radio,
  onContextMenu,
  row,
  mark,
  eye,
  dim: dimmed = false,
}: {
  label: string;
  icon: React.ReactNode;
  expanded: boolean;
  onToggle: () => void;
  depth: number;
  count?: number;
  bold?: boolean;
  children?: React.ReactNode;
  trailingAction?: { icon: React.ReactNode; onClick: () => void; ariaLabel: string };
  /** A radio left of the trailing action: on for the active part, or the design shown with none. */
  radio?: { on: boolean; onClick: () => void; ariaLabel: string };
  onContextMenu?: (e: React.MouseEvent) => void;
  /** Dragging, dropping and the menu of a part's, assembly's or folder's row. */
  row?: TreeRowHooks;
  /** A small mark after the label, with what it means as its tooltip. */
  mark?: { icon: React.ReactNode; label: string };
  /** An eye at the row's right end, right of the other controls; hidden dims the row's icon and name. */
  eye?: { hidden: boolean; onClick: () => void; ariaLabel: string };
  /** Dims the row's icon and name, as a suppressed row is. */
  dim?: boolean;
}) {
  const controls = (eye ? 1 : 0) + (trailingAction ? 1 : 0) + (radio ? 1 : 0);
  const trailingRight = eye ? 26 : 4;
  const dim = eye?.hidden || dimmed ? { opacity: 0.45 } : {};
  return (
    <>
      <div style={{ position: 'relative', ...dropHintStyle(row?.dropHint) }} {...row?.rowProps}>
        {row?.rename ? (
          <div style={{ ...styles.treeNodeBtn, paddingLeft: rowIndent(depth), cursor: 'default' }}>
            <span style={styles.expandIcon}>{expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}</span>
            <span style={{ display: 'inline-flex' }}>{icon}</span>
            <RenameField name={label} onDone={row.rename} />
          </div>
        ) : (
          <button
            type="button"
            style={{
              ...styles.treeNodeBtn,
              paddingLeft: rowIndent(depth),
              paddingRight: 8 + controls * 22,
              fontWeight: bold ? 600 : 500,
              fontSize: bold ? 12 : 11,
              color: bold ? T.textSecondary : T.textSecondary,
            }}
            onClick={onToggle}
            onContextMenu={onContextMenu ?? row?.onContextMenu}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = T.surface4;
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
            }}
          >
            <span style={styles.expandIcon}>{expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}</span>
            <span style={{ display: 'inline-flex', ...dim }}>{icon}</span>
            <span style={{ ...styles.treeNodeLabel, ...dim }}>{label}</span>
            {mark && (
              <span style={styles.mark} title={mark.label} aria-label={mark.label}>
                {mark.icon}
              </span>
            )}
            {count !== undefined && <span style={styles.badge}>{count}</span>}
          </button>
        )}
        {eye && (
          <button
            type="button"
            style={styles.trailingActionBtn}
            onClick={(e) => {
              e.stopPropagation();
              eye.onClick();
            }}
            aria-label={eye.ariaLabel}
            title={eye.ariaLabel}
          >
            {eye.hidden ? <EyeOff size={11} strokeWidth={1.5} /> : <Eye size={11} strokeWidth={1.5} />}
          </button>
        )}
        {trailingAction && (
          <button
            type="button"
            style={{ ...styles.trailingActionBtn, right: trailingRight }}
            onClick={(e) => {
              e.stopPropagation();
              trailingAction.onClick();
            }}
            aria-label={trailingAction.ariaLabel}
            title={trailingAction.ariaLabel}
          >
            {trailingAction.icon}
          </button>
        )}
        {radio && (
          <button
            type="button"
            role="radio"
            aria-checked={radio.on}
            style={{ ...styles.trailingActionBtn, right: trailingAction ? trailingRight + 22 : trailingRight }}
            onClick={(e) => {
              e.stopPropagation();
              if (!radio.on) radio.onClick();
            }}
            aria-label={radio.ariaLabel}
            title={radio.ariaLabel}
          >
            <span style={{ ...styles.radio, ...(radio.on ? styles.radioOn : {}) }} />
          </button>
        )}
      </div>
      {expanded && children}
    </>
  );
}

function FeatureRowView({
  row,
  depth,
  pastRollback,
  selected,
  renaming,
  onClick,
  onDoubleClick,
  onRename,
  onContextMenu,
  eye,
}: {
  eye?: { hidden: boolean; onToggle: () => void };
  row: FeatureRow;
  depth: number;
  pastRollback: boolean;
  selected: boolean;
  renaming: boolean;
  onClick: (additive: boolean) => void;
  onDoubleClick: () => void;
  onRename: (name: string | null) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const color = featureTypeColors[row.iconKey] ?? T.textMuted;
  const failed = row.status === 'failed';
  const blocked = row.status === 'blocked';
  // Built, but not as authored: amber as a blocked row, with the warning as its tooltip.
  const warned = row.status === 'success' && row.warning !== undefined;
  const border = selected
    ? `2px solid ${T.accent}`
    : failed
      ? `2px solid ${T.danger}`
      : blocked || warned
        ? `2px solid ${T.warningStrong}`
        : '2px solid transparent';
  const background = selected ? T.accentSoft : failed ? T.dangerSoft : 'transparent';
  const hoverBackground = failed ? T.dangerSoftHover : T.surface3;
  const type = featureTypeLabel(row.type, row.iconKey);
  const tooltip = failed
    ? `${row.name} (${type}): ${row.message ?? 'did not build'}`
    : blocked
      ? `${row.name} (${type}): ${row.message ?? 'waits on an earlier feature'}`
      : warned
        ? `${row.name} (${type}): ${row.warning}`
        : `${row.name} (${type}). Right-click for options`;
  return (
    <div
      role="button"
      tabIndex={0}
      data-feature-row
      style={{
        ...styles.featureNode,
        paddingLeft: rowIndent(depth),
        background,
        borderLeft: border,
        opacity: row.suppressed || pastRollback ? 0.45 : 1,
        position: 'relative',
        ...(eye ? { paddingRight: 28 } : {}),
      }}
      onClick={(e) => onClick(e.shiftKey || e.ctrlKey || e.metaKey)}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onMouseEnter={(e) => {
        if (!selected) e.currentTarget.style.background = hoverBackground;
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = background;
      }}
      title={tooltip}
    >
      <span style={{ ...styles.featureIconWrap, background: tint(color, 9), color }}>
        {getFeatureIcon(row.iconKey, 12)}
      </span>
      {renaming ? (
        <RenameField name={row.name} onDone={onRename} />
      ) : (
        <span style={{ ...styles.featureName, color: failed ? T.dangerStrong : undefined }}>{row.name}</span>
      )}
      {row.suppressed && (
        <span style={styles.statusIcon}>
          <FeatureSuppressedIcon size={10} />
        </span>
      )}
      {row.frozen && (
        <span style={styles.statusIcon} title="Frozen" aria-label="Frozen">
          <Snowflake size={11} strokeWidth={1.5} color={H.sky} />
        </span>
      )}
      {failed && (
        <span style={styles.statusIcon} title={row.message}>
          <FeatureWarningIcon size={12} color={T.danger} />
        </span>
      )}
      {blocked && (
        <span style={styles.statusIcon} title={row.message}>
          <Pause size={11} strokeWidth={1.5} color={T.warningStrong} />
        </span>
      )}
      {!row.suppressed && !failed && !blocked && row.dof === 0 && (
        <span style={styles.statusIcon} title="Fully constrained" aria-label="Fully constrained">
          <Lock size={11} strokeWidth={1.5} color={T.accent} />
        </span>
      )}
      {!row.suppressed && !failed && !blocked && row.dof !== undefined && row.dof > 0 && (
        <span
          style={styles.statusIcon}
          title={`Under-constrained · ${row.dof} DOF`}
          aria-label={`Under-constrained, ${row.dof} DOF`}
        >
          <LockOpen size={11} strokeWidth={1.5} color={T.textFaint} />
        </span>
      )}
      {eye && (
        <button
          type="button"
          style={styles.trailingActionBtn}
          aria-label={eye.hidden ? `Show ${row.name}` : `Hide ${row.name}`}
          title={eye.hidden ? 'Show' : 'Hide'}
          onClick={(e) => {
            e.stopPropagation();
            eye.onToggle();
          }}
        >
          {eye.hidden ? <EyeOff size={11} strokeWidth={1.5} /> : <Eye size={11} strokeWidth={1.5} />}
        </button>
      )}
    </div>
  );
}

/** A body row: its colour, its name (edited in place on a double-click or Rename), and its eye; dimmed while hidden. */
function BodyRowView({
  body,
  defaultIcon,
  depth,
  selected,
  onClick,
  onContextMenu,
  onToggleVisible,
  renaming,
  onStartRename,
  onRename,
}: {
  body: BrowserBody;
  /** The icon colour of a body with no colour of its own. */
  defaultIcon: string;
  depth: number;
  selected: boolean;
  onClick: (mods: { shift: boolean; toggle: boolean }) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  /** Absent for a solid of a shape holding several, which shows and hides as the shape does. */
  onToggleVisible?: () => void;
  renaming: boolean;
  onStartRename: () => void;
  onRename: (name: string | null) => void;
}) {
  const background = selected ? T.accentSoft : 'transparent';
  const color = body.color ?? defaultIcon;
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        style={{
          ...styles.featureNode,
          paddingLeft: rowIndent(depth),
          paddingRight: 28,
          background,
          borderLeft: selected ? `2px solid ${T.accent}` : '2px solid transparent',
          opacity: body.visible ? 1 : 0.45,
        }}
        onClick={(e) => onClick({ shift: e.shiftKey, toggle: e.ctrlKey || e.metaKey })}
        onDoubleClick={onStartRename}
        onContextMenu={onContextMenu}
        onMouseEnter={(e) => {
          if (!selected) e.currentTarget.style.background = T.surface3;
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = background;
        }}
        title={`${body.name}. Double-click to rename, right-click for options`}
      >
        <span style={{ ...styles.featureIconWrap, background: tint(color, 9), color }}>
          <Box size={12} fill={color} fillOpacity={0.35} />
        </span>
        {renaming ? (
          <RenameField name={body.name} onDone={onRename} />
        ) : (
          <span style={styles.featureName}>{body.name}</span>
        )}
      </button>
      {onToggleVisible && (
        <button
          type="button"
          style={styles.trailingActionBtn}
          aria-label={body.visible ? `Hide ${body.name}` : `Show ${body.name}`}
          title={body.visible ? 'Hide' : 'Show'}
          onClick={onToggleVisible}
        >
          {body.visible ? <Eye size={11} strokeWidth={1.5} /> : <EyeOff size={11} strokeWidth={1.5} />}
        </button>
      )}
    </div>
  );
}

/** A row of a part's Origin: a standard plane (with its plane mark), axis or the origin point, in its colour. */
function OriginRow({
  label,
  color,
  depth,
  plane,
  selected,
  onClick,
  shown,
  onToggleShown,
}: {
  label: string;
  color: string;
  depth: number;
  plane?: boolean;
  selected: boolean;
  onClick: (additive: boolean) => void;
  /** Whether it is drawn; with `onToggleShown`, the row has its eye. */
  shown?: boolean;
  onToggleShown?: () => void;
}) {
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        style={{ ...styles.originItem, paddingLeft: rowIndent(depth), ...(selected ? styles.selectedRow : {}) }}
        onClick={(e) => onClick(e.shiftKey || e.ctrlKey || e.metaKey)}
        onMouseEnter={(e) => {
          if (!selected) e.currentTarget.style.background = T.surface3;
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = selected ? T.accentSoft : 'transparent';
        }}
      >
        <span style={{ ...styles.originDot, background: color }} />
        {plane && (
          <svg width={12} height={12} viewBox="0 0 12 12" style={{ flexShrink: 0 }}>
            <rect x="1" y="3" width="10" height="6" rx="1" stroke={color} strokeWidth="1" fill={tint(color, 8)} />
          </svg>
        )}
        <span style={styles.originLabel}>{label}</span>
      </button>
      {onToggleShown && (
        <button
          type="button"
          style={styles.trailingActionBtn}
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
          title={shown ? 'Hide' : 'Show'}
          onClick={onToggleShown}
        >
          {shown ? <Eye size={11} strokeWidth={1.5} /> : <EyeOff size={11} strokeWidth={1.5} />}
        </button>
      )}
    </div>
  );
}

/** A name edited in place: Enter or leaving the field gives the name, Escape null. */
export function RenameField({ name, onDone }: { name: string; onDone: (name: string | null) => void }) {
  const [value, setValue] = useState(name);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      value={value}
      style={styles.renameInput}
      onChange={(e) => setValue(e.currentTarget.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={() => onDone(value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') onDone(value);
        if (e.key === 'Escape') onDone(null);
      }}
    />
  );
}

/**
 * A colour input that reports once, when the picker closes on a colour
 * (its `change` event), not on every step of a drag in the picker.
 */
function CustomColour({ initial, onPick }: { initial: string; onPick: (color: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const pick = useRef(onPick);
  useEffect(() => {
    pick.current = onPick;
  });
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    const changed = () => pick.current(input.value.toLowerCase());
    input.addEventListener('change', changed);
    return () => input.removeEventListener('change', changed);
  }, []);
  return <input ref={ref} type="color" aria-label="Custom color" defaultValue={initial} style={styles.colorInput} />;
}

export function MenuButton({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      style={{ ...styles.contextItem, color: danger ? T.danger : T.textSecondary }}
      onClick={onClick}
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = danger ? T.dangerSoft : T.surface3;
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
      }}
    >
      <span style={styles.contextItemIcon}>{icon}</span>
      <span>{label}</span>
    </button>
  );
}

/** Feature types whose output the eye shows or hides: sketches and construction geometry. */
const CONSTRUCTION_TYPES: ReadonlySet<string> = new Set([
  'core.constructionPlane',
  'core.constructionAxis',
  'core.constructionPoint',
  'core.constructionFrame',
]);

const ContextMenu = forwardRef<
  HTMLDivElement,
  { x: number; y: number; entries: MenuEntry[]; onAction: (a: FeatureAction) => void }
>(function ContextMenu({ x, y, entries, onAction }, ref) {
  return (
    <div ref={ref} style={{ ...styles.contextMenu, left: x, top: y }}>
      {entries.map((entry) => (
        <div key={entry.action}>
          {entry.danger && <div style={styles.contextDivider} />}
          <button
            type="button"
            style={{ ...styles.contextItem, color: entry.danger ? T.danger : T.textSecondary }}
            onClick={() => onAction(entry.action)}
            onMouseEnter={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = entry.danger ? T.dangerSoft : T.surface3;
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
            }}
          >
            <span style={styles.contextItemIcon}>{MENU_ICONS[entry.action]}</span>
            <span>{entry.label}</span>
          </button>
        </div>
      ))}
    </div>
  );
});

const styles: Record<string, React.CSSProperties> = {
  root: { width: '100%', height: '100%', display: 'flex', flexDirection: 'column', background: T.surface2 },
  header: {
    padding: '8px 12px',
    borderBottom: `1px solid ${T.borderStrong}`,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
  },
  headerActionBtn: {
    width: 20,
    height: 20,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    borderRadius: 3,
    padding: 0,
  },
  headerActions: { marginLeft: 'auto', display: 'inline-flex', gap: 2 },
  radio: {
    width: 10,
    height: 10,
    borderRadius: '50%',
    border: `1.5px solid ${T.borderControl}`,
    boxSizing: 'border-box',
    background: T.surface,
  },
  radioOn: { border: `3px solid ${T.accent}` },
  headerTitle: { fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: 1, color: T.textMuted },
  content: { flex: 1, overflow: 'auto', padding: '2px 0' },
  treeNodeBtn: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    width: '100%',
    height: 26,
    padding: '0 8px',
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    fontSize: 11,
    fontWeight: 500,
    color: T.textSecondary,
    transition: 'background 0.1s',
    textAlign: 'left',
  },
  treeNodeLabel: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  expandIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 14,
    color: T.textFaint,
    flexShrink: 0,
  },
  badge: {
    fontSize: 9,
    fontWeight: 600,
    color: T.textFaint,
    background: T.surface4,
    padding: '1px 5px',
    borderRadius: 8,
    minWidth: 16,
    textAlign: 'center',
  },
  trailingActionBtn: {
    position: 'absolute',
    right: 4,
    top: '50%',
    transform: 'translateY(-50%)',
    width: 20,
    height: 20,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    borderRadius: 3,
    padding: 0,
    color: T.textDisabled,
  },
  featureNode: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    height: 26,
    padding: '0 8px',
    border: 'none',
    background: 'transparent',
    cursor: 'pointer',
    fontSize: 11,
    color: T.textSecondary,
    transition: 'background 0.1s',
    textAlign: 'left',
    userSelect: 'none',
  },
  selectedRow: { background: T.accentSoft, borderLeft: `2px solid ${T.accent}` },
  featureIconWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 18,
    height: 18,
    borderRadius: 3,
    flexShrink: 0,
  },
  featureName: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  statusIcon: { display: 'inline-flex', alignItems: 'center', flexShrink: 0 },
  originItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    height: 22,
    fontSize: 10,
    color: T.textFaint,
    padding: '0 8px',
    width: '100%',
    border: 'none',
    borderLeft: '2px solid transparent',
    background: 'transparent',
    cursor: 'pointer',
    textAlign: 'left',
  },
  originDot: { width: 4, height: 4, borderRadius: 2, flexShrink: 0 },
  originLabel: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  emptyText: { display: 'block', padding: '4px 12px', fontSize: 10, color: T.textDisabled, fontStyle: 'italic' },
  renameInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 11,
    padding: '1px 4px',
    border: `1px solid ${T.accentBorder}`,
    borderRadius: 3,
    outline: 'none',
  },
  contextMenu: {
    position: 'fixed',
    background: T.surface,
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 8,
    boxShadow: `0 4px 16px ${T.shadow}`,
    padding: 4,
    zIndex: 1000,
    minWidth: 160,
  },
  contextItem: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    height: 30,
    padding: '0 10px',
    border: 'none',
    borderRadius: 5,
    background: 'transparent',
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: 500,
    color: T.textSecondary,
    textAlign: 'left',
    transition: 'background 0.1s',
  },
  contextItemIcon: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 18,
    color: 'inherit',
  },
  contextDivider: { height: 1, background: T.surface4, margin: '3px 8px' },
  menuScroll: { maxHeight: 240, overflowY: 'auto' },
  mark: { display: 'inline-flex', alignItems: 'center', flexShrink: 0 },
  paramRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    height: 22,
    fontSize: 11,
    color: T.textTertiary,
    paddingRight: 8,
  },
  paramName: { color: T.textSecondary, fontWeight: 500, flexShrink: 0 },
  paramConfigured: {
    flexShrink: 0,
    fontSize: 9,
    color: H.magenta,
    background: tint(H.magenta, 10),
    borderRadius: 3,
    padding: '0 3px',
    lineHeight: '13px',
  },
  paramValue: {
    flex: 1,
    color: T.textFaint,
    fontFamily: 'monospace',
    fontSize: 10,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    textAlign: 'right',
  },
  configSelect: {
    flex: 1,
    minWidth: 0,
    height: 20,
    fontSize: 11,
    border: `1px solid ${T.borderStrong}`,
    borderRadius: 3,
    background: T.surface,
  },
  colorLabel: {
    fontSize: 10,
    fontWeight: 600,
    color: T.textFaint,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    padding: '6px 10px 2px',
  },
  colorGrid: { display: 'grid', gridTemplateColumns: 'repeat(6, 18px)', gap: 5, padding: '4px 10px 6px' },
  colorActions: { display: 'flex', gap: 6, padding: '0 10px 6px' },
  colorTextBtn: {
    position: 'relative',
    flex: 1,
    height: 24,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: `1px solid ${T.border}`,
    borderRadius: 4,
    background: T.surface2,
    color: T.textSecondary,
    fontSize: 11,
    cursor: 'pointer',
    padding: 0,
    fontFamily: 'inherit',
    overflow: 'hidden',
  },
  colorInput: { position: 'absolute', inset: 0, opacity: 0, cursor: 'pointer', width: '100%', height: '100%' },
  swatch: {
    width: 18,
    height: 18,
    borderRadius: 3,
    border: `1px solid ${T.borderStrong}`,
    cursor: 'pointer',
    padding: 0,
  },
};

/** The browser's styles, for rows other modules draw in it. */
export const browserStyles = styles;
